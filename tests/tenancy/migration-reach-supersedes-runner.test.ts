// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: a reach check that supersedes an earlier one, through the real migration runner on a hosted-shaped database: the authorised change commits, unrelated reach under it refuses with the run rolled back, and both files keep their ledger checksums
//
// A replacement API-role check through the runner (applyMigrations), on a
// hosted-shaped database: fresh install and upgrade. The authorised change is
// the live receive policy moved off `authenticated`, which the shipped
// 20261211144531 check refuses. Its replacement is that same check with the
// one pin changed, naming the old check in `-- supersedes:`. The replacement
// lets the authorised change commit, still refuses unrelated reach with the
// whole run rolled back, and both files stay protected by their checksums. The
// role the move makes belongs to the cluster, so each case drops it (#3693).

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { connectAsAdmin } from '../../packages/core-records/src/tenancy/database.ts';
import {
  applyMigrations,
  readMigrations,
  type Migration,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import { databaseUrlFromEnvironment, type EmptyDatabase } from '../support/fresh-database.ts';
import { syntheticMigration } from '../support/prefix-harness.ts';
import { createHostedShapedDatabase } from './hosted-shaped-database.ts';
import { snapshot } from './migration-runner-reach-support.ts';

const OLD_ID = '20261211144531';
// The list ends at the old check, so a later shipped check (one that pins the
// live receive policy its own way, as #3183's replacement does) never runs in
// these cases: they prove the runner's contract, not today's newest check.
const shipped = readMigrations('migrations');
const onDisk = shipped.slice(0, shipped.findIndex((m) => m.version.startsWith(`${OLD_ID}_`)) + 1);
if (onDisk.length === 0) throw new Error(`migration ${OLD_ID} is not on disk`);
const oldSql = readFileSync(
  new URL(
    `../../migrations/${OLD_ID}_api_roles_outside_public_policies_check.sql`,
    import.meta.url,
  ),
  'utf8',
);
const PIN = "p.polroles = array[(select oid from pg_roles where rolname = 'authenticated')]";
const MOVED_PIN =
  'p.polroles = array[(select oid from pg_roles where rolname = ' +
  "case when p.polname = 'ops_live_receive' then 'later_live_receiver' else 'authenticated' end)]";

/** The old check with the live receive pin moved, as a reviewed replacement would be. */
function replacementSql(header: boolean): string {
  if (!oldSql.includes(PIN)) throw new Error('the shipped check no longer holds the pin');
  return `${header ? `-- supersedes: ${OLD_ID}\n` : ''}${oldSql.replace(PIN, MOVED_PIN)}`;
}

const replacement = (header = true): Migration =>
  syntheticMigration('9001_api_roles_live_replacement_check', replacementSql(header));
const moved = syntheticMigration(
  '9002_live_receive_moved',
  `do $$ begin create role later_live_receiver nologin;
   exception when duplicate_object or unique_violation then null; end $$;
   alter policy ops_live_receive on realtime.messages to later_live_receiver`,
);
const unrelated = syntheticMigration(
  '9003_unrelated_reach',
  'create policy later_open on realtime.messages for select to anon using (true)',
);
const marker = syntheticMigration('9004_pending_marker', 'create table ops.pending_marker(id int)');

async function liveReceiveRoles(db: EmptyDatabase): Promise<unknown> {
  const [row] = await db.admin.execute<{ roles: string }>(
    `select string_agg(pg_get_userbyid(r), ',') as roles
       from pg_policy p cross join unnest(p.polroles) r
      where p.polrelid = 'realtime.messages'::regclass and p.polname = 'ops_live_receive'`,
  );
  return row?.roles;
}

const LATER_ROLE = 'later_live_receiver';

/** One statement as the server's owner, in no case's database: a role outlives them all. */
async function onCluster(text: string): Promise<readonly Record<string, unknown>[]> {
  const admin = connectAsAdmin(databaseUrlFromEnvironment() ?? '', { source: 'harness' });
  try {
    return await admin.execute(text);
  } finally {
    await admin.close();
  }
}

const refusal = (error: unknown): string => (error instanceof Error ? error.message : 'committed');

// eslint-disable-next-line max-lines-per-function -- one runner contract, fresh and upgrade
describe.skipIf(databaseUrlFromEnvironment() === undefined)('a superseding reach check', () => {
  let db: EmptyDatabase | undefined;

  afterEach(async () => {
    await db?.drop();
    db = undefined;
    await onCluster(`drop role if exists ${LATER_ROLE}`);
  });

  it('without the header, the old check refuses the authorised move and nothing commits', async () => {
    db = await createHostedShapedDatabase('supersede_control', { migrations: onDisk });
    const before = await snapshot(db);
    const outcome = await applyMigrations(db.admin, [...onDisk, replacement(false), moved]).catch(
      (error: unknown) => error,
    );
    expect(refusal(outcome)).toContain(
      `reach check ${OLD_ID}_api_roles_outside_public_policies_check, run again after ` +
        '9002_live_receive_moved, refused',
    );
    expect(await snapshot(db)).toEqual(before);
    expect(await liveReceiveRoles(db)).toBe('authenticated');
  }, 240_000);

  it('on upgrade, commits the authorised move and keeps later runs working', async () => {
    db = await createHostedShapedDatabase('supersede_upgrade', { migrations: onDisk });
    const list = [...onDisk, replacement(), moved];
    expect((await applyMigrations(db.admin, list)).applied).toEqual([
      replacement().version,
      moved.version,
    ]);
    expect(await liveReceiveRoles(db)).toBe('later_live_receiver');
    // A later run with pending work replays the replacement, not the old check.
    expect((await applyMigrations(db.admin, [...list, marker])).applied).toEqual([marker.version]);
    const ledger = await db.admin.execute<{ version: string; checksum: string }>(
      `select version, checksum from ops.schema_migrations where version = any($1)`,
      [[`${OLD_ID}_api_roles_outside_public_policies_check`, replacement().version]],
    );
    expect(ledger.map((row) => row.version).toSorted()).toEqual([
      `${OLD_ID}_api_roles_outside_public_policies_check`,
      replacement().version,
    ]);
  }, 240_000);

  it('on upgrade, refuses unrelated reach under the replacement and rolls the run back', async () => {
    db = await createHostedShapedDatabase('supersede_reach', { migrations: onDisk });
    const before = await snapshot(db);
    const outcome = await applyMigrations(db.admin, [
      ...onDisk,
      replacement(),
      moved,
      unrelated,
    ]).catch((error: unknown) => error);
    expect(refusal(outcome)).toContain(
      'reach check 9001_api_roles_live_replacement_check, run again after 9003_unrelated_reach, refused',
    );
    expect(await snapshot(db)).toEqual(before);
    expect(await liveReceiveRoles(db)).toBe('authenticated');
  }, 240_000);

  it('on a fresh install, commits the move with the replacement and refuses unrelated reach', async () => {
    db = await createHostedShapedDatabase('supersede_fresh', { migrations: [] });
    const outcome = await applyMigrations(db.admin, [
      ...onDisk,
      replacement(),
      moved,
      unrelated,
    ]).catch((error: unknown) => error);
    expect(refusal(outcome)).toContain(
      'Nothing was applied; the database is still without any migration.',
    );
    const [left] = await db.admin.execute<{ ledger: string | null }>(
      `select to_regclass('ops.schema_migrations')::text as ledger`,
    );
    expect(left?.ledger).toBeNull();
    const applied = (await applyMigrations(db.admin, [...onDisk, replacement(), moved])).applied;
    expect(applied.at(-1)).toBe(moved.version);
    expect(applied).toHaveLength(onDisk.length + 2);
    expect(await liveReceiveRoles(db)).toBe('later_live_receiver');
  }, 240_000);

  it.each([
    ['the replaced check', `${OLD_ID}_api_roles_outside_public_policies_check`],
    ['the replacement', '9001_api_roles_live_replacement_check'],
  ])(
    'protects %s by its ledger checksum after the move commits',
    async (_, version) => {
      db = await createHostedShapedDatabase('supersede_checksum', { migrations: onDisk });
      const list = [...onDisk, replacement(), moved];
      await applyMigrations(db.admin, list);
      const before = await snapshot(db);
      const changed = list.map((m) =>
        m.version === version ? { version, checksum: 'changed', statements: m.statements } : m,
      );
      await expect(applyMigrations(db.admin, [...changed, marker])).rejects.toThrow(
        'An applied migration is history; write a new one.',
      );
      expect(await snapshot(db)).toEqual(before);
    },
    240_000,
  );

  // Last in the file: every case before it made the role or could have.
  it('leaves no role of its own on the cluster', async () => {
    expect(await onCluster(`select rolname from pg_roles where rolname = '${LATER_ROLE}'`)).toEqual(
      [],
    );
  });
});
