// SPDX-License-Identifier: AGPL-3.0-only
//
// The migrate run's admission to the made-up guard (made-up-only.ts says what
// the guard is for). On a staging database the guard stands on, a reviewed
// migration's writes, a backfill of a tenant table included, are the run's own
// and pass the guard, as the seed's do, so staging does not refuse its next
// deploy. Any other write by the owner still lands in the guard's ledger.
//
// The guard admits a write when the transaction's `ops_astro.writer` equals
// the session's `ops_astro.seeder` and the guard's table of admitted sessions
// holds that value's digest for this backend (made-up-install.ts). The run's
// tag is a secret this process makes and never stores; the guard holds only
// its digest, for the run's one backend (`connectAsAdmin` opens one), so it
// ends with the session. It is set only inside each of the run's transactions,
// so a write on the same session outside one, or on any other session, is
// still noted. It is only ever sent as a parameter, and an error from a
// statement that sends it is replaced by one that names only the SQLSTATE,
// since the driver's error holds the statement's parameters.
//
// Before it, the run puts the guard's watch in place as this code has it. One
// installed before the watch ran as its caller has its owner's rights, and the
// API-role checks the run ends with refuse that. It is committed first, so the
// checks judge the very watch that stays.
import { createHash, randomBytes } from 'node:crypto';
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import { WATCH } from './made-up-install.ts';

/** The guard's table of admitted sessions' tag digests (made-up-install.ts). */
const SEEDS = 'ops_astro_made_up.seeds';

/**
 * The connection to migrate through: on a database the guard stands on, with
 * its watch put in place, and each of the connection's transactions tagged as
 * the run's own; where no guard was ever installed, production among them,
 * `admin` itself, with nothing written.
 */
export async function vouchForMigrations(admin: AdminConnection): Promise<AdminConnection> {
  const [found] = await admin.execute<{ yes: boolean; watched: boolean }>(
    `select to_regclass('${SEEDS}') is not null as yes,
            to_regprocedure('ops_astro_made_up.watch()') is not null as watched`,
  );
  if (found?.yes !== true) return admin;
  if (found.watched)
    await admin.transaction(async (execute) => {
      await execute(`set local lock_timeout = '5s'`);
      await execute(WATCH);
    });
  const secret = randomBytes(32).toString('hex');
  await admin.execute(`delete from ${SEEDS} where pid not in (select pid from pg_stat_activity)`);
  await admin.execute(
    `insert into ${SEEDS} select pid, backend_start, $1 from pg_stat_activity
      where pid = pg_backend_pid() on conflict do nothing`,
    [createHash('sha256').update(secret).digest('hex')],
  );
  await withTag(admin.execute, `select set_config('ops_astro.seeder', $1, false)`, secret);
  return {
    ...admin,
    transaction: async (run, options) =>
      await admin.transaction(async (execute) => {
        await withTag(execute, `select set_config('ops_astro.writer', $1, true)`, secret);
        return await run(execute);
      }, options),
  };
}

/**
 * One statement that sends the tag. The driver's error for it holds the
 * statement's parameters, the tag among them, so it is replaced by one that
 * names only the SQLSTATE, with no cause.
 */
async function withTag(
  execute: AdminConnection['execute'],
  text: string,
  secret: string,
): Promise<void> {
  try {
    await execute(text, [secret]);
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    const state = typeof code === 'string' && /^[0-9A-Z]{5}$/u.test(code) ? code : 'unknown';
    // oxlint-disable-next-line preserve-caught-error -- its parameters hold the tag
    throw new Error(
      `made-up-migrate: the migrate run could not set its tag (SQLSTATE ${state}); nothing was applied`,
    );
  }
}
