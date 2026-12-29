// SPDX-License-Identifier: AGPL-3.0-only
//
// The hosted endings worker's own database logins (docs/local/AUTH-ADMIN.md),
// so the owner's never lies on its machine and they can be ended without any other.
//
//   node scripts/ops/endings-logins.ts make [--production]
//   node scripts/ops/endings-logins.ts end [--production]
//
// `staging-logins.mjs after-reset` does not make them: it gives every login of
// its step a new password, so on a live installation the others would stop
// until their settings followed. This touches these logins and no other.
//
// `make` makes one login in the application's group and one that may only take
// the business lookup's role, and, once the migrations have made its group, one for
// the named owner's way back. It refuses if any of them is there, so a password in
// use is never changed. `end` drops them all: stop the worker first,
// as a session that is open lives on without its login. To renew, end and make.
//
// A person's act, with STAGING_PROJECT_REF, PRODUCTION_PROJECT_REF,
// DATABASE_ADMIN_URL and OPS_LOGINS_DIR as `staging-logins.mjs` takes them, each
// refused as there. `make` writes one owner-only file per setting in a new
// owner-only folder, named after the setting and holding its whole address; the
// person deletes the folder once they are placed. Nothing printed carries a value.

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  connectAsAdmin,
  type AdminConnection,
} from '../../packages/core-records/src/tenancy/database.ts';
import {
  EXISTING_LOGINS,
  IDLE_IN_TRANSACTION,
  loginAddresses,
  loginsBeyondTheirGroup,
  loginsRefusal,
  projectRefSetting,
  statementsFor,
  type ExistingLogin,
  type Login,
  type LoginAddress,
} from './staging-logins.ts';
import { Refusal } from './staging-reset.ts';

type Execute = AdminConnection['execute'];

/** Session mode, as every job on the machine; `after-reset`, as their groups come of the migrations. */
export const ENDINGS_LOGINS: readonly Login[] = [
  {
    step: 'after-reset',
    setting: 'DATABASE_URL',
    role: 'ops_astro_endings_login',
    group: 'ops_astro_app',
    inherit: true,
    port: 5432,
  },
  {
    step: 'after-reset',
    setting: 'DATABASE_LOOKUP_URL',
    role: 'ops_astro_endings_lookup_login',
    group: 'ops_astro_lookup',
    inherit: false,
    port: 5432,
  },
  {
    step: 'after-reset',
    setting: 'DATABASE_WAY_BACK_URL',
    role: 'ops_astro_way_back_login',
    group: 'ops_astro_way_back_worker',
    inherit: false,
    port: 5432,
  },
];
/** The one group an installation may not have yet; its login is then left out. */
const MAY_BE_ABSENT = 'ops_astro_way_back_worker';
/** One for the worker, one while it judges its logins at the start, one for a session not yet closed. */
const CONNECTION_LIMIT = 3;

const ROLES = ENDINGS_LOGINS.map((login) => login.role);

/** The logins whose groups are there. Refuses without the two every installation has. */
export async function loginsToMake(execute: Execute): Promise<readonly Login[]> {
  const rows = await execute<{ rolname: string }>(
    'select rolname from pg_roles where rolname = any($1)',
    [ENDINGS_LOGINS.map((login) => login.group)],
  );
  const there = new Set(rows.map((row) => row.rolname));
  const missing = ENDINGS_LOGINS.filter(
    (login) => !there.has(login.group) && login.group !== MAY_BE_ABSENT,
  );
  if (missing.length > 0) throw new Refusal('the migrations have not made the groups yet');
  return ENDINGS_LOGINS.filter((login) => there.has(login.group));
}

const existing = async (execute: Execute): Promise<readonly ExistingLogin[]> =>
  await execute<ExistingLogin>(EXISTING_LOGINS, [ROLES]);

/** Makes the logins of `addresses` in one transaction's statements, and judges what came of it. */
export async function makeLogins(
  execute: Execute,
  addresses: readonly LoginAddress[],
): Promise<void> {
  const [already] = await existing(execute);
  if (already !== undefined) throw new Refusal(`${already.rolname} is there already`);
  for (const statement of statementsFor('after-reset', addresses)) {
    // oxlint-disable-next-line no-await-in-loop -- in order: a grant needs its role
    await execute(statement);
  }
  for (const { login } of addresses) {
    // oxlint-disable-next-line no-await-in-loop -- in order
    await execute(`alter role ${login.role} connection limit ${String(CONNECTION_LIMIT)}`);
    // oxlint-disable-next-line no-await-in-loop -- in order
    await execute(
      `alter role ${login.role} set idle_in_transaction_session_timeout = '${IDLE_IN_TRANSACTION}'`,
    );
  }
  const made = await existing(execute);
  const beyond = loginsBeyondTheirGroup(made, ENDINGS_LOGINS);
  if (beyond !== undefined) throw new Refusal(beyond);
  if (made.length !== addresses.length) throw new Refusal('not every login was made');
}

/** Drops the logins that are there, each only while it holds its one group and nothing else. */
export async function endLogins(execute: Execute): Promise<readonly string[]> {
  const there = await existing(execute);
  const beyond = loginsBeyondTheirGroup(there, ENDINGS_LOGINS);
  if (beyond !== undefined) throw new Refusal(beyond);
  for (const { rolname } of there) {
    if (!ROLES.includes(rolname)) throw new Refusal('a login of another name was read');
    // oxlint-disable-next-line no-await-in-loop -- one login after another
    await execute(`drop role ${rolname}`);
  }
  return there.map((row) => row.rolname);
}

async function make(admin: AdminConnection, folder: string, project: string): Promise<string> {
  const env = process.env;
  const logins = await loginsToMake(admin.execute);
  const addresses = loginAddresses(
    env['DATABASE_ADMIN_URL'] ?? '',
    project,
    'after-reset',
    undefined,
    logins,
  );
  // An existing folder refuses the run before the database is touched, and each address is
  // written before its password is set, so none is set that nobody holds.
  mkdirSync(folder, { mode: 0o700 });
  try {
    for (const { login, address } of addresses) {
      writeFileSync(join(folder, login.setting), address, { mode: 0o600, flag: 'wx' });
    }
    await admin.transaction(async (execute) => {
      await makeLogins(execute, addresses);
    });
  } catch (error) {
    // Rolled back: the addresses name passwords the database never took.
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
  return `made ${logins.map((login) => login.setting).join(', ')}`;
}

/** Only a refusal's own words and an error's kind: a driver's text can carry the address. */
function said(error: unknown): string {
  if (error instanceof Refusal) return `refused: ${error.message}. Nothing was changed.`;
  const { code, name } = (error ?? {}) as { readonly code?: unknown; readonly name?: unknown };
  if (code === 'EEXIST') return 'refused: OPS_LOGINS_DIR exists. Nothing was changed.';
  const state = typeof code === 'string' && /^[0-9A-Z]{5}$/u.test(code) ? ` ${code}` : '';
  // A commit whose answer was lost may have made them: said as unknown, not as undone.
  return `stopped (${typeof name === 'string' ? name : 'error'}${state}). Run end, then make again.`;
}

async function main(args: readonly string[]): Promise<number> {
  const env = process.env;
  const [action, ...rest] = args;
  // The step stands in for the action: every refusal of the settings is `staging-logins.ts`'s own.
  const step = ['after-reset', ...rest];
  const refusal =
    action === 'make' || action === 'end'
      ? loginsRefusal(
          { ...env, OPS_LOGINS_DIR: action === 'end' ? 'unused' : env['OPS_LOGINS_DIR'] },
          step,
        )
      : 'name one action: make or end';
  if (refusal !== undefined) {
    console.error(`endings-logins: refused: ${refusal}. Nothing was changed.`);
    return 1;
  }
  // Test-only, as in `staging-logins.mjs`: no setting or environment can set it.
  const reach = new URL(env['DATABASE_ADMIN_URL'] ?? '');
  const marks = globalThis as unknown as Record<symbol, unknown>;
  if (marks[Symbol.for('ops-astro.test.plaintext-at-loopback')] === true) {
    reach.searchParams.set('sslmode', 'disable');
  }
  const admin = connectAsAdmin(reach.toString(), { source: 'logins' });
  try {
    if (action === 'make') {
      const project = env[projectRefSetting(step)] ?? '';
      console.log(`endings-logins: ${await make(admin, env['OPS_LOGINS_DIR'] ?? '', project)}`);
    } else {
      const ended = await admin.transaction(async (execute) => await endLogins(execute));
      console.log(
        `endings-logins: ended ${ended.length === 0 ? 'none, none was there' : ended.join(', ')}`,
      );
    }
    return 0;
  } catch (error) {
    console.error(`endings-logins: ${said(error)}`);
    return 1;
  } finally {
    await admin.close();
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
