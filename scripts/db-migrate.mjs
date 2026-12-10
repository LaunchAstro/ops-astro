// SPDX-License-Identifier: AGPL-3.0-only
//
// Apply the migrations to the local database, in ID order, once each.
//
// The runner is `packages/core-records/src/tenancy/migrate.ts` and this script
// does not reimplement it. That matters: the ledger, the checksum check on an
// already-applied file, and the rule that a file and its ledger row commit
// together are properties the tenancy tests exercise, and a second
// implementation here would be a second set of properties nobody tests.
//
// It connects as the owner through `DATABASE_ADMIN_URL`, never `DATABASE_URL`.
// The runtime role owns nothing and may create nothing, which is what makes
// runtime DDL a refusal from the server rather than a convention -- so the role
// that runs migrations has to be a different one, and naming it here is part of
// how that stays true.
//
// The runner refuses beside any session that could be using the old schema
// (active, in a transaction or holding a lock), and after its bounded lock
// waits, and this script offers no way round either: no flag, no environment
// variable, no options. The supported upgrade is the API and GoTrue stopped,
// this, then both started.
//
// On a staging database the made-up guard stands on, the run vouches for its
// own writes (`vouchForMigrations`), so a migration that backfills a tenant
// table does not leave staging refusing its next deploy. Anywhere else,
// production included, that step writes nothing.

import { fileURLToPath } from 'node:url';
import { readEnvFile } from '../packages/core-records/src/env-file.ts';
import { connectAsAdmin } from '../packages/core-records/src/tenancy/database.ts';
import {
  MigrationLockTimeout,
  MigrationRefused,
  MigrationRoleCannotSee,
  migrate,
} from '../packages/core-records/src/tenancy/migrate.ts';
import { vouchForMigrations } from './ops/made-up-migrate.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

/** `.local/db.env` is what `scripts/local/db-up.sh` writes. The environment wins. */
function adminUrl() {
  if (process.env.DATABASE_ADMIN_URL) return process.env.DATABASE_ADMIN_URL;
  return readEnvFile(`${root}.local/db.env`).DATABASE_ADMIN_URL || undefined;
}

const url = adminUrl();
if (!url) {
  console.error('db-migrate: no DATABASE_ADMIN_URL. Run scripts/local/db-up.sh first.');
  process.exit(1);
}

const admin = connectAsAdmin(url, { source: 'migration' });
try {
  const { applied, alreadyApplied } = await migrate(
    await vouchForMigrations(admin),
    `${root}migrations`,
  );
  for (const version of alreadyApplied) console.log(`db-migrate: ${version} already applied`);
  for (const version of applied) console.log(`db-migrate: ${version} applied`);
  console.log(
    `db-migrate: ${applied.length} applied, ${alreadyApplied.length} already there, ` +
      `${applied.length + alreadyApplied.length} in the ledger`,
  );
} catch (error) {
  if (
    !(error instanceof MigrationRefused) &&
    !(error instanceof MigrationLockTimeout) &&
    !(error instanceof MigrationRoleCannotSee)
  ) {
    throw error;
  }
  console.error(`db-migrate: ${error.message}`);
  for (const s of error instanceof MigrationRoleCannotSee ? [] : error.sessions) {
    console.error(
      `db-migrate:   connected: pid ${s.pid}, login ${s.usename}, ` +
        `application "${s.application_name ?? ''}", from ${s.client_addr ?? 'local socket'}, ` +
        `since ${s.backend_start}, state ${s.state ?? '?'}, ` +
        `transaction since ${s.xact_start ?? 'none'}, holding ${s.holds ?? 'no lock'}`,
    );
  }
  process.exitCode = 2;
} finally {
  await admin.close();
}
