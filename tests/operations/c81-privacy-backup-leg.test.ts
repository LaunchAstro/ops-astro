// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: C81 and S0-5 (#3754): a canary person erased by the privacy runbook is searched for in a backup taken before the erasure and restored; the copy holds them only where the live database did, and the erasure re-applied leaves the breach record alone
//
// C81 and S0-5: the manual privacy runbook's backup leg, on made-up data. The
// canary person is planted, a backup is taken as the backup job takes it
// (`pg_dump` as the backup identity, over the job's schemas), the person is
// erased by the runbook, and the backup is restored into a database of its own.
// The runbook's finder then searches that copy: it holds the canary exactly
// where the live database held it when the backup was taken, each a copy the
// runbook keeps ("Backup not yet rolled off"), and nowhere else. The runbook
// re-applies the erasure before restored data is used, so after it the one copy
// left is the incident, kept as a breach record, as in the live database. A
// container suite: it runs `pg_dump` and `pg_restore` in the fixture's Postgres.

import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect } from '../../packages/core-records/src/tenancy/database.ts';
import { createWorld, serverUrl, type World } from '../acceptance/world.ts';
import { fixtureContainer, refuseWithoutFixtureContainer } from '../support/fixture-container.ts';
import { findCopies, type Hit } from './c81-privacy-runbook-finder.ts';
import { eraseCanaryPerson, plantCanaryPerson } from './c81-privacy-runbook-plant.ts';

refuseWithoutFixtureContainer();

if (serverUrl === undefined) {
  console.warn('operations/c81-privacy-backup-leg: DATABASE_URL is unset, so nothing below ran.');
}

const CANARY = `qx7backup${randomUUID().slice(0, 8)}`;
const PERSON = { personId: randomUUID(), canary: CANARY, name: `Casey ${CANARY}` };
const RESTORED = `c81_restored_${randomBytes(6).toString('hex')}`;
const BACKUP_DUMP = '../../scripts/ops/backup-dump.mjs';

let world: World;

/** `args` run in the fixture's container; what it printed, or a failure naming the program alone. */
function inContainer(args: readonly string[], input?: Buffer): Buffer {
  const [program = ''] = args;
  const ran = spawnSync('docker', ['exec', '-i', fixtureContainer(), ...args], {
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
  expect(ran.status, `${program}: ${ran.stderr.toString().slice(0, 400)}`).toBe(0);
  return ran.stdout;
}

const psql = (database: string, text: string): Buffer =>
  inContainer(['psql', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1', '-qc', text]);

/** The world's database as the backup job dumps it. */
async function backup(): Promise<Buffer> {
  const { SCHEMAS } = (await import(
    /* @vite-ignore */
    BACKUP_DUMP
  )) as { SCHEMAS: readonly string[] };
  return inContainer([
    'pg_dump',
    '-U',
    'postgres',
    '-d',
    world.db.name,
    '--format=custom',
    '--role=ops_astro_backup',
    ...SCHEMAS.map((schema) => `--schema=${schema}`),
  ]);
}

/** The archive restored into a database of its own, beside the live one. */
function restore(archive: Buffer): void {
  psql('postgres', `create database ${RESTORED} template template0`);
  // The archive makes its own public schema; the empty one would collide.
  psql(RESTORED, 'drop schema public');
  inContainer(
    ['pg_restore', '-U', 'postgres', '-d', RESTORED, '--exit-on-error', '--single-transaction'],
    archive,
  );
}

/** `url` with its database changed, and nothing else. */
function onDatabase(url: string, database: string): string {
  const changed = new URL(url);
  changed.pathname = `/${database}`;
  return changed.toString();
}

/** The runbook's finder for the canary, as an operator runs it, on one database. */
async function copiesIn(database: string): Promise<readonly Hit[]> {
  const admin = process.env['DATABASE_ADMIN_URL'] ?? serverUrl ?? '';
  const found = await findCopies(onDatabase(admin, database), ['--text', CANARY], 'alpha');
  expect(found.code, found.stderr).toBe(0);
  return found.hits;
}

const named = (hits: readonly Hit[]): string[] =>
  hits.map((hit) => `${hit.table}:${hit.id}`).toSorted();

/** The runbook's erasure, re-applied to the restored copy as the application. */
async function eraseInRestored(found: readonly Hit[]): Promise<void> {
  const app = connect(onDatabase(world.db.appUrl, RESTORED));
  try {
    await eraseCanaryPerson(app, world.alpha, PERSON.personId, found);
  } finally {
    await app.close();
  }
}

describe.skipIf(serverUrl === undefined)('C81 the privacy runbook on a restored backup', () => {
  beforeAll(async () => {
    world = await createWorld('c81_backup');
  }, 180_000);

  afterAll(async () => {
    if (world === undefined) return;
    psql('postgres', `drop database if exists ${RESTORED} with (force)`);
    await world.close();
  });

  it('C81 manual privacy runbook: a backup restored from before the erasure holds the canary only in lawfully kept copies', async () => {
    const incident = `privacy_incidents:${await plantCanaryPerson(world, PERSON)}`;
    const before = await copiesIn(world.db.name);
    for (const table of ['people', 'person_identifiers', 'records', 'privacy_incidents']) {
      expect(
        before.map((hit) => hit.table),
        table,
      ).toContain(table);
    }
    const archive = await backup();
    await eraseCanaryPerson(world.db.app, world.alpha, PERSON.personId, before);
    expect(named(await copiesIn(world.db.name)), 'live, after the erasure').toStrictEqual([
      incident,
    ]);

    restore(archive);
    const restored = await copiesIn(RESTORED);
    expect(named(restored), 'the backup, as it was taken').toStrictEqual(named(before));

    await eraseInRestored(restored);
    expect(named(await copiesIn(RESTORED)), 'the restored copy before its use').toStrictEqual([
      incident,
    ]);
  }, 180_000);
});
