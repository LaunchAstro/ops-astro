// SPDX-License-Identifier: AGPL-3.0-only
//
// C58's endings loop, run by `apps/endings/main.ts` (`pnpm endings [--once]`).
//
// Runs on the environment's machine beside the forwarder, never on Vercel. It
// holds the owner's login (for the cross-business reads only), the application
// login (for each business's settle, under tenancy), `GOTRUE_URL` and the
// caller secret, `AUTH_ADMIN_SECRET`. The provider key stays in the Edge Function. Every
// `ACCESS_ENDING_RETRY_SECONDS` it asks the provider for the steps each access
// ending and each factor reset (C59) still owes; `--once` runs one pass and
// exits 1 if that pass failed: it could not finish, or a step ended on a fault
// (a provider fault, or an ending's login lock not taken in time) and is still
// owed.
// Nothing here prints a setting's value or a fault's words.

import { setTimeout as pause } from 'node:timers/promises';
import {
  connect,
  connectAsAdmin,
  type AdminConnection,
  type Database,
} from '../../packages/core-records/src/index.ts';
import { goTrueLogins } from '../api/auth/provider-logins.ts';
import { retryHostedJobs } from './hosted-pass.ts';
import { hostedAnswers } from './hosted-answers.ts';
import { wayBackPass, type WayBack } from './owner-recovery.ts';
import { openWayBack, wayBackStore } from './way-back-store.ts';
import {
  ACCESS_ENDING_RETRY_SECONDS,
  endingsSettings,
  retryOwedSteps,
  type PassCount,
} from './pass.ts';

/** The steps owed at the provider: by the hosted function, or by this process on a loopback. */
const owedSteps = async (
  settings: Extract<ReturnType<typeof endingsSettings>, { readonly ok: true }>,
  owner: AdminConnection,
  app: Database,
  issuer: string,
): Promise<PassCount> =>
  await (settings.kind === 'hosted'
    ? retryHostedJobs(owner, settings.authAdmin)
    : retryOwedSteps(owner, app, goTrueLogins(settings.adminKey, issuer)));

/**
 * The named owner's way back, first in the pass, on a login of its own and
 * never on the owner's. It holds back nobody's ending: a missing key is said
 * here, in a fixed word, and the pass goes on. Without that login it is left
 * alone, and the owner's `check` finds no word of this worker.
 */
async function recovery(
  login: ReturnType<typeof openWayBack>,
  app: Database,
  env: Readonly<Record<string, string | undefined>>,
  hosted: boolean,
): Promise<WayBack> {
  const came =
    typeof login === 'string'
      ? login
      : await wayBackPass(wayBackStore(login), app, {
          environment: env,
          // On a loopback this process takes the step itself.
          helperAnswers: async () =>
            !hosted ||
            (await hostedAnswers(env['GOTRUE_URL'] ?? '', env['AUTH_ADMIN_SECRET'] ?? '')),
        });
  if (!isWell(came)) process.stderr.write(`endings: the way back is not ready: ${came}\n`);
  return came;
}

const isWell = (came: WayBack): boolean => ['ready', 'not-named', 'no-login'].includes(came);

export async function main(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<number> {
  const settings = endingsSettings(env);
  if (!settings.ok) {
    process.stderr.write(`endings: ${settings.problem}\n`);
    return 2;
  }
  let app, owner;
  try {
    owner = connectAsAdmin(env['DATABASE_ADMIN_URL'] as string, { source: 'admin' });
    app = connect(env['DATABASE_URL'] as string, { source: 'runtime' });
  } catch {
    // What postgres.js threw may carry the string; only the setting names leave.
    process.stderr.write('endings: DATABASE_URL or DATABASE_ADMIN_URL could not be opened\n');
    return 2;
  }
  const back = openWayBack(env);
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- first: a request lives ten minutes
      const wayBack = await recovery(back, app, env, settings.kind === 'hosted');
      try {
        // oxlint-disable-next-line no-await-in-loop -- one pass at a time, by design
        const pass = await owedSteps(settings, owner, app, env['GOTRUE_URL'] as string);
        process.stdout.write(`${JSON.stringify({ owed: pass.owed, wayBack })}\n`);
        if (pass.faults > 0 && argv.includes('--once')) {
          process.stderr.write('endings: a step failed and is still owed\n');
          return 1;
        }
      } catch {
        if (argv.includes('--once')) {
          process.stderr.write('endings: the pass failed\n');
          return 1;
        }
        process.stderr.write('endings: a pass failed; the next one retries\n');
      }
      if (argv.includes('--once')) return isWell(wayBack) ? 0 : 1;
      // oxlint-disable-next-line no-await-in-loop -- the retry interval
      await pause(ACCESS_ENDING_RETRY_SECONDS * 1000);
    }
  } finally {
    await Promise.all([
      owner.close(),
      app.close(),
      typeof back === 'string' ? undefined : back.close(),
    ]);
  }
}
