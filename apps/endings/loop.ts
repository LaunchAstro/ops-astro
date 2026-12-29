// SPDX-License-Identifier: AGPL-3.0-only
//
// C58's endings loop, run by `apps/endings/main.ts` (`pnpm endings [--once]`).
//
// Runs on the environment's machine beside the forwarder, never on Vercel. It
// holds the business lookup's login (for the businesses' ids), the application
// login (for each business's owed jobs, under tenancy), `GOTRUE_URL` and the
// caller secret, `AUTH_ADMIN_SECRET`. The provider key stays in the Edge Function, and the
// owner's login is refused in each setting the worker reads (`hosted-logins.ts`). On a loopback issuer, with its databases on the
// same machine, it settles each step itself, with the owner's login for the cross-business reads. Every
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
  RUNTIME_IDLE_SECONDS,
  type AdminConnection,
  type Database,
} from '../../packages/core-records/src/index.ts';
import { goTrueLogins } from '../api/auth/provider-logins.ts';
import { tooWideLogin } from './hosted-logins.ts';
import { retryHostedJobs, type HostedPassCount } from './hosted-pass.ts';
import {
  ACCESS_ENDING_RETRY_SECONDS,
  endingsSettings,
  retryOwedSteps,
  type PassCount,
} from './pass.ts';

/** The login that reads across businesses: the lookup's hosted, the owner's on a loopback. */
function acrossBusinesses(
  kind: 'local' | 'hosted',
  env: Readonly<Record<string, string | undefined>>,
): AdminConnection {
  return kind === 'hosted'
    ? connectAsAdmin(env['DATABASE_LOOKUP_URL'] as string, {
        source: 'lookup',
        idleSeconds: RUNTIME_IDLE_SECONDS,
      })
    : connectAsAdmin(env['DATABASE_ADMIN_URL'] as string, { source: 'admin' });
}

/** Both logins' connections; `undefined`, said without the string, where one can't be opened. */
function opened(
  kind: 'local' | 'hosted',
  env: Readonly<Record<string, string | undefined>>,
): { readonly across: AdminConnection; readonly app: Database } | undefined {
  try {
    const across = acrossBusinesses(kind, env);
    return { across, app: connect(env['DATABASE_URL'] as string, { source: 'runtime' }) };
  } catch {
    // What postgres.js threw may carry the string; only the setting names leave.
    process.stderr.write('endings: a database login could not be opened\n');
    return undefined;
  }
}

type Settings = Extract<ReturnType<typeof endingsSettings>, { readonly ok: true }>;

const passOver = async (
  settings: Settings,
  across: AdminConnection,
  app: Database,
  env: Readonly<Record<string, string | undefined>>,
): Promise<PassCount & Partial<HostedPassCount>> =>
  await (settings.kind === 'hosted'
    ? retryHostedJobs(across, app, settings.authAdmin)
    : retryOwedSteps(across, app, goTrueLogins(settings.adminKey, env['GOTRUE_URL'] as string)));

export async function main(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<number> {
  const settings = endingsSettings(env);
  if (!settings.ok) {
    process.stderr.write(`endings: ${settings.problem}\n`);
    return 2;
  }
  const logins = opened(settings.kind, env);
  if (logins === undefined) return 2;
  const { across, app } = logins;
  // On a loopback the owner's login is what the pass reads with.
  let judged = settings.kind === 'local';
  try {
    for (;;) {
      try {
        // Asked before the first pass, and again until the database has answered once.
        // oxlint-disable-next-line no-await-in-loop -- nothing is read before it
        const wide = judged ? undefined : await tooWideLogin(env);
        if (wide !== undefined) {
          process.stderr.write(
            `endings: ${wide} opens a login that can do too much for this worker\n`,
          );
          return 2;
        }
        judged = true;
        // Loopback asks no businesses of the lookup, so its line has no count of them.
        // oxlint-disable-next-line no-await-in-loop -- one pass at a time, by design
        const { owed, businesses, faults } = await passOver(settings, across, app, env);
        process.stdout.write(`${JSON.stringify({ owed, businesses })}\n`);
        if (faults > 0 && argv.includes('--once')) {
          process.stderr.write('endings: a step failed and is still owed\n');
          return 1;
        }
      } catch {
        const once = argv.includes('--once');
        process.stderr.write(
          once ? 'endings: the pass failed\n' : 'endings: a pass failed; the next one retries\n',
        );
        if (once) return 1;
      }
      if (argv.includes('--once')) return 0;
      // oxlint-disable-next-line no-await-in-loop -- the retry interval
      await pause(ACCESS_ENDING_RETRY_SECONDS * 1000);
    }
  } finally {
    await Promise.all([across.close(), app.close()]);
  }
}
