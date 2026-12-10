// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  connectAsAdmin,
  type AdminConnection,
} from '../../packages/core-records/src/tenancy/database.ts';
import {
  applyMigrations,
  readMigrations,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import {
  createEmptyDatabase,
  databaseUrlFromEnvironment,
  type EmptyDatabase,
} from '../support/fresh-database.ts';
import { syntheticMigration } from '../support/prefix-harness.ts';
import { createHostedShapedDatabase } from './hosted-shaped-database.ts';
import { leadingVerb } from '../../packages/core-records/src/tenancy/statements.ts';

const onDisk = readMigrations('migrations');
const shim = readFileSync(new URL('../support/realtime-shim.sql', import.meta.url), 'utf8');

async function snapshot(db: EmptyDatabase) {
  return await db.admin.execute(
    `
    select (select jsonb_agg(m order by version) from ops.schema_migrations m) as ledger,
           (select jsonb_agg(row(n.nspname, c.relname, c.relkind, c.relowner, c.relacl)
                              order by n.nspname, c.relname)
              from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where n.nspname not like 'pg_%' and n.nspname <> 'information_schema') as relations,
           pg_has_role((select oid from pg_roles where rolname = 'anon'),
                       (select oid from pg_roles where rolname = $1), 'member') as owner_membership,
           (select oid from pg_roles where rolname = 'later_reach_owner') as later_owner`,
    [db.restrictedRole],
  );
}

function afterLedger(
  admin: AdminConnection,
  version: string,
  runAfter: () => Promise<void>,
): AdminConnection {
  return {
    ...admin,
    async transaction(run, options) {
      return await admin.transaction(
        async (execute) =>
          await run(async <Row>(sql: string, parameters?: readonly unknown[]) => {
            const rows = await execute<Row>(sql, parameters);
            if (
              sql.startsWith('insert into ops.schema_migrations') &&
              parameters?.[0] === version
            ) {
              await runAfter();
            }
            return rows;
          }),
        options,
      );
    },
  };
}

it('every shipped API-role check is one DO block, and revoke migrations are not checks', () => {
  const checks = onDisk.filter((m) => /_api_roles_.*check$/u.test(m.version));
  expect(checks.length).toBeGreaterThanOrEqual(4);
  for (const check of checks) {
    expect(check.statements, check.version).toHaveLength(1);
    expect(leadingVerb(check.statements[0] ?? ''), check.version).toBe('DO');
  }
  expect(checks.some((m) => m.version.endsWith('_revoke'))).toBe(false);
});

// eslint-disable-next-line max-lines-per-function -- the runner's commit boundary and controls
describe.skipIf(databaseUrlFromEnvironment() === undefined)('reach at migration commit', () => {
  let db: EmptyDatabase | undefined;

  async function hosted() {
    db = await createHostedShapedDatabase('reach_upgrade');
    return db;
  }

  afterEach(async () => {
    await db?.drop();
    db = undefined;
  });

  it('rolls back a fresh hosted install when a later migration grants PUBLIC a public table', async () => {
    db = await createEmptyDatabase({ part: 'reach_fresh' });
    await db.admin.execute(shim);
    await db.admin.execute(`
      do $$ begin
        if not exists (select from pg_roles where rolname = 'anon') then
          create role anon nologin;
        end if;
        if not exists (select from pg_roles where rolname = 'service_role') then
          create role service_role nologin;
        end if;
      end $$;
      grant usage on schema public to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
      alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    `);
    const outcome = await applyMigrations(db.admin, [
      ...onDisk,
      syntheticMigration('9001_later_public_grant', 'grant select on public.businesses to public'),
    ]).catch((error: unknown) => error);
    const [left] = await db.admin.execute<{ ledger: string | null; businesses: string | null }>(
      `select to_regclass('ops.schema_migrations')::text as ledger,
              to_regclass('public.businesses')::text as businesses`,
    );

    expect({
      message: outcome instanceof Error ? outcome.message : 'run committed',
      ...left,
    }).toEqual({
      message:
        'migrate: reach check 20261208150000_api_roles_reach_check, run again after ' +
        '9001_later_public_grant, refused: an API role may reach public through a grant to PUBLIC. ' +
        'Nothing was applied; the database is still without any migration.',
      ledger: null,
      businesses: null,
    });
  }, 240_000);

  it.each([
    ['a grant to PUBLIC', 'grant select on public.businesses to public'],
    ['a privilege naming it', 'grant select on public.businesses to authenticated'],
    [
      'a privilege naming it',
      `create schema later; create view later.v as select * from public.businesses;
      grant select on later.v to anon`,
    ],
    [
      'a security definer routine',
      `create schema later;
      create function later.f() returns int language sql security definer as 'select 1'`,
    ],
    [
      'membership in an owner',
      `create role later_reach_owner nologin; create table public.later_owned(id int);
      alter table public.later_owned owner to later_reach_owner;
      revoke all on public.later_owned from later_reach_owner; grant later_reach_owner to anon`,
    ],
    [
      'MAINTAIN on a relation',
      `create schema later; create table later.t(id int);
      grant maintain on later.t to anon`,
    ],
    [
      'a user mapping for PUBLIC',
      `create extension postgres_fdw;
      create server later_srv foreign data wrapper postgres_fdw;
      create user mapping for public server later_srv`,
    ],
  ])(
    'rolls back the whole upgrade when the tail adds %s',
    async (route, plant) => {
      const built = await hosted();
      const before = await snapshot(built);
      const outcome = await applyMigrations(built.admin, [
        ...onDisk,
        syntheticMigration('9001_pending_marker', 'create table ops.pending_marker(id int)'),
        syntheticMigration('9002_later_reach', plant),
      ]).catch((error: unknown) => error);
      expect(outcome).toMatchObject({
        message: expect.stringContaining('run again after 9002_later_reach, refused:'),
        cause: {
          message: expect.stringContaining(`an API role may reach public through ${route}`),
        },
      });
      expect(await snapshot(built)).toEqual(before);
      expect(await built.admin.execute("select to_regnamespace('later') as schema")).toEqual([
        { schema: null },
      ]);
    },
    240_000,
  );

  it('refuses an upgrade that omits an already applied check before executing its pending file', async () => {
    const built = await hosted();
    const before = await snapshot(built);
    await expect(
      applyMigrations(built.admin, [syntheticMigration('9001_missing_checks', 'select 1 / 0')]),
    ).rejects.toThrow(
      'migrate: applied reach check 20261208150000_api_roles_reach_check is missing from the supplied migrations. Nothing was applied.',
    );
    expect(await snapshot(built)).toEqual(before);
  }, 240_000);

  it('replays a newly named check after a later file, without a maintained version list', async () => {
    const built = await hosted();
    const before = await snapshot(built);
    const futureCheck = syntheticMigration(
      '9001_api_roles_future_check',
      `do $$ begin
      if to_regclass('ops.future_marker') is not null then raise exception 'late marker'; end if;
    end $$`,
    );
    await expect(
      applyMigrations(built.admin, [
        ...onDisk,
        futureCheck,
        syntheticMigration('9002_future_marker', 'create table ops.future_marker(id int)'),
      ]),
    ).rejects.toThrow(
      'reach check 9001_api_roles_future_check, run again after 9002_future_marker, refused: late marker',
    );
    expect(await snapshot(built)).toEqual(before);
  }, 240_000);

  it('commits a clean tail and a grant repaired in the same batch, then applies nothing twice', async () => {
    const built = await hosted();
    const opened = syntheticMigration('9001_opened', 'grant select on public.businesses to public');
    const closed = syntheticMigration(
      '9002_closed',
      'revoke select on public.businesses from public',
    );
    const all = [...onDisk, opened, closed];
    expect((await applyMigrations(built.admin, all)).applied).toEqual([
      opened.version,
      closed.version,
    ]);
    expect((await applyMigrations(built.admin, all)).applied).toEqual([]);
    // Nothing pending comes before the missing-check check, even for an old prefix.
    expect((await applyMigrations(built.admin, onDisk.slice(0, 1))).applied).toEqual([]);
  }, 240_000);

  it('keeps an early prefix usable and validates checksums on reached checks', async () => {
    db = await createEmptyDatabase({ part: 'reach_prefix' });
    expect((await applyMigrations(db.admin, onDisk.slice(0, 1))).applied).toEqual([
      onDisk[0]?.version,
    ]);
    await applyMigrations(db.admin, onDisk);
    const before = await snapshot(db);
    const changed = onDisk.map((m) =>
      m.version.endsWith('_api_roles_reach_check') ? { ...m, checksum: 'changed' } : m,
    );
    await expect(
      applyMigrations(db.admin, [
        ...changed,
        syntheticMigration('9001_changed_check', 'select 1 / 0'),
      ]),
    ).rejects.toThrow('An applied migration is history; write a new one.');
    expect(await snapshot(db)).toEqual(before);
  }, 240_000);

  it('sees reach committed by another connection after the final ledger insert', async () => {
    const built = await hosted();
    await built.admin.execute('create sequence public.later_sequence');
    const url = new URL(databaseUrlFromEnvironment() ?? '');
    url.pathname = `/${built.name}`;
    const other = connectAsAdmin(url.toString());
    const pending = syntheticMigration(
      '9001_racing_grant',
      'create table ops.pending_marker(id int)',
    );
    let committed = false;
    const runner = afterLedger(built.admin, pending.version, async () => {
      await other.execute('grant usage on sequence public.later_sequence to public');
      committed = true;
    });
    try {
      await expect(applyMigrations(runner, [...onDisk, pending])).rejects.toThrow(
        'reach check 20261208150000_api_roles_reach_check',
      );
      expect(committed).toBe(true);
      expect(
        await built.admin.execute(
          `select to_regclass('ops.pending_marker') as marker,
        exists(select from ops.schema_migrations where version = $1) as ledger,
        has_sequence_privilege('anon', 'public.later_sequence', 'usage') as external_grant`,
          [pending.version],
        ),
      ).toEqual([{ marker: null, ledger: false, external_grant: true }]);
    } finally {
      await other.close();
      await built.admin.execute('revoke usage on sequence public.later_sequence from public');
    }
    expect((await applyMigrations(built.admin, [...onDisk, pending])).applied).toEqual([
      pending.version,
    ]);
  }, 240_000);
});
