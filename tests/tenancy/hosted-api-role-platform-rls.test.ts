// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment, type EmptyDatabase } from '../support/fresh-database.ts';
import { createHostedShapedDatabase } from './hosted-shaped-database.ts';

const CHECK = new URL(
  '../../migrations/20261229112000_api_roles_platform_row_security_pg_net_check.sql',
  import.meta.url,
);
/** The check it replaces, which refuses pg_net's tables as it refuses any other. */
const REPLACED = new URL(
  '../../migrations/20261213140919_api_roles_platform_row_security_check.sql',
  import.meta.url,
);
const TABLE = `create schema R_s; grant usage on schema R_s to public;
  create table R_s.objects (id int); alter table R_s.objects owner to R`;
const PARTITION = `create schema R_s; grant usage on schema R_s to public;
  create table R_s.messages (id int) partition by list (id);
  create table R_s.child partition of R_s.messages for values in (1);
  alter table R_s.messages owner to R; alter table R_s.child owner to R;
  alter table R_s.messages enable row level security`;

const PLATFORM_ROLES = `do $$ begin
  if not exists(select 1 from pg_roles where rolname='supabase_admin') then create role supabase_admin nologin superuser; end if;
  if not exists(select 1 from pg_roles where rolname='supabase_realtime_admin') then create role supabase_realtime_admin nologin; end if;
end $$`;
const VAULT = `${PLATFORM_ROLES}; create schema vault;
  create table vault.secrets(id int); alter table vault.secrets owner to supabase_admin;
  set local role supabase_admin; grant select, delete on vault.secrets to service_role; reset role`;
const SUBSCRIPTIONS = `${PLATFORM_ROLES}; create table realtime.subscription(id int);
  alter table realtime.subscription owner to supabase_realtime_admin;
  grant usage on schema realtime to supabase_realtime_admin;
  set local role supabase_realtime_admin; grant select on realtime.subscription to anon, authenticated, service_role; reset role`;
/** As pg_net 0.20 makes them: the platform's tables, every table right to PUBLIC, no row security. */
const NET_TABLE = (table: string) => `create table ${table}(id bigint);
  alter table ${table} owner to supabase_admin;
  set local role supabase_admin; grant all on ${table} to public; reset role`;
const NET_SCHEMA = `${PLATFORM_ROLES}; create schema net; grant usage on schema net to public`;
const QUEUE = `${NET_SCHEMA}; ${NET_TABLE('net.http_request_queue')}`;
const PG_NET = `${QUEUE}; ${NET_TABLE('net._http_response')}`;
const NET_CASES = [
  ['both pg_net tables', PG_NET],
  ['the pg_net request queue alone', QUEUE],
  ['the pg_net answers alone', `${NET_SCHEMA}; ${NET_TABLE('net._http_response')}`],
];
const NET_DRIFTS = [
  ['a third table in the pg_net schema', `${PG_NET}; ${NET_TABLE('net.another')}`],
  [
    'a table of the same name in another schema',
    `${PG_NET}; create schema R_s; ${NET_TABLE('R_s.http_request_queue')}`,
  ],
  ['a changed queue owner', `${PG_NET}; alter table net.http_request_queue owner to R`],
  ['a changed responses owner', `${PG_NET}; alter table net._http_response owner to R`],
  ...[
    'select',
    'insert',
    'update',
    'delete',
    'truncate',
    'references',
    'trigger',
    'maintain',
  ].flatMap((right) =>
    ['http_request_queue', '_http_response'].map((table) => [
      `${table} without PUBLIC ${right}`,
      `${PG_NET}; revoke ${right} on net.${table} from public`,
    ]),
  ),
  ['an extra queue grantee', `${PG_NET}; grant select on net.http_request_queue to anon`],
  ['an extra answer grantee', `${PG_NET}; grant select on net._http_response to service_role`],
  ['a column grant too', `${PG_NET}; grant select(id) on net.http_request_queue to public`],
  [
    'an extra reachable member grant on the queue',
    `${PG_NET}; create role R_parent nologin; grant select on net.http_request_queue to R_parent;
    grant R_parent to anon with inherit false, set true`,
  ],
  [
    'PUBLIC rights from a different grantor',
    `${PG_NET}; revoke select on net.http_request_queue from public;
    create role R_grantor nologin; grant select on net.http_request_queue to R_grantor with grant option;
    set local role R_grantor; grant select on net.http_request_queue to public; reset role`,
  ],
  [
    'a role named as PUBLIC is, in its place',
    `${PG_NET}; revoke all on net.http_request_queue from public; create role "PUBLIC" nologin;
    grant all on net.http_request_queue to "PUBLIC"; grant "PUBLIC" to anon`,
  ],
  ['an API role that is the platform owner', `${PG_NET}; grant supabase_admin to anon`],
  ['a migrator member of the platform owner', `${PG_NET}; grant supabase_admin to R`],
  ['another table open beside them', `${PG_NET}; ${TABLE}; grant select on R_s.objects to public`],
];
const REVIEWED_PLATFORM_CASES = [
  ['the exact Vault platform grants', VAULT],
  ['the exact Realtime subscription platform grants', SUBSCRIPTIONS],
];
const PLATFORM_DRIFTS = [
  [
    'authenticated membership of the Vault grantee',
    `${VAULT}; grant service_role to authenticated`,
  ],
  ['anon membership of the Vault grantee', `${VAULT}; grant service_role to anon`],
  ['anon membership of a Realtime grantee', `${SUBSCRIPTIONS}; grant authenticated to anon`],
  [
    'indirect SET-only membership of the Vault grantee',
    `${VAULT}; create role R_bridge nologin; grant service_role to R_bridge;
      grant R_bridge to anon with inherit false, set true`,
  ],
  [
    'indirect membership of a Realtime grantee',
    `${SUBSCRIPTIONS}; create role R_bridge nologin; grant authenticated to R_bridge;
      grant R_bridge to anon`,
  ],
  ['an extra Vault privilege', `${VAULT}; grant insert on vault.secrets to service_role`],
  ['a partial Vault privilege set', `${VAULT}; revoke delete on vault.secrets from service_role`],
  ['an extra Vault grantee', `${VAULT}; grant select on vault.secrets to anon`],
  ['a PUBLIC Vault grant', `${VAULT}; grant select on vault.secrets to public`],
  ['a column-only extra Vault grant', `${VAULT}; grant select(id) on vault.secrets to anon`],
  ['a grant option', `${VAULT}; grant select on vault.secrets to service_role with grant option`],
  ['a changed owner', `${VAULT}; alter table vault.secrets owner to R`],
  [
    'a different grantor',
    `${VAULT}; revoke select, delete on vault.secrets from service_role;
    create role R_grantor nologin; grant usage on schema vault to R_grantor;
    grant select, delete on vault.secrets to R_grantor with grant option;
    set local role R_grantor; grant select, delete on vault.secrets to service_role; reset role`,
  ],
  ['a migrator member of the platform owner', `${VAULT}; grant supabase_admin to R`],
  [
    'an extra reachable member grant',
    `${VAULT}; create role R_parent nologin;
    grant select on vault.secrets to R_parent; grant R_parent to anon with inherit false, set true`,
  ],
  [
    'an extra Realtime privilege',
    `${SUBSCRIPTIONS}; set local role supabase_realtime_admin;
    grant insert on realtime.subscription to anon; reset role`,
  ],
  [
    'an incomplete Realtime grantee set',
    `${SUBSCRIPTIONS}; set local role supabase_realtime_admin;
    revoke select on realtime.subscription from authenticated; reset role`,
  ],
];

const REFUSED_TABLES = [
  ['an anon grant on an outside table', `${TABLE}; grant select on R_s.objects to anon`],
  [
    'an authenticated grant on an outside table',
    `${TABLE}; grant select on R_s.objects to authenticated`,
  ],
  [
    'a service-role grant on an outside table',
    `${TABLE}; grant select on R_s.objects to service_role`,
  ],
  ['a PUBLIC table grant', `${TABLE}; grant select on R_s.objects to public`],
  ['a PUBLIC column grant', `${TABLE}; grant select (id) on R_s.objects to public`],
  [
    'a SET-only member column grant',
    `${TABLE}; create role R_member nologin; grant select (id) on R_s.objects to R_member;
       grant R_member to authenticated with inherit false, set true`,
  ],
  [
    'a directly granted partition whose parent has row security',
    `${PARTITION}; grant select on R_s.child to anon`,
  ],
  [
    'a partitioned table without row security',
    `${PARTITION}; alter table R_s.messages disable row level security;
       grant insert on R_s.messages to anon`,
  ],
  [
    'an API-owned table with its owner ACL revoked',
    `${TABLE}; alter table R_s.objects owner to anon; revoke all on R_s.objects from anon`,
  ],
  [
    'a platform superuser-owned relation',
    `${TABLE}; create role R_platform nologin superuser;
       alter table R_s.objects owner to R_platform;
       set local role R_platform; grant select on R_s.objects to anon; reset role`,
  ],
  [
    'a grant in a schema without USAGE',
    `${TABLE}; revoke usage on schema R_s from public; grant select on R_s.objects to anon`,
  ],
];

const PRESERVED_TABLES = [
  ['the clean migrated catalogue', 'select 1'],
  ['a non-superuser migrator', 'set local role R'],
  ['an unreachable outside table', TABLE],
  [
    'a dropped formerly granted column',
    `${TABLE}; alter table R_s.objects add column removed int; grant select (removed) on R_s.objects to anon; alter table R_s.objects drop column removed`,
  ],
  [
    'an API-readable relation with row security enabled',
    `${TABLE}; alter table R_s.objects enable row level security;
       grant select on R_s.objects to anon, authenticated, service_role`,
  ],
  [
    'a parent-only grant with row security enabled on the parent',
    `${PARTITION}; grant select on R_s.messages to anon`,
  ],
];

async function runCheck(db: EmptyDatabase, plant: string, check = readFileSync(CHECK, 'utf8')) {
  const role = `platform_rls_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  await db.admin.transaction(async (execute) => {
    await execute(`create role ${role} nologin; ${plant.replaceAll('R', role)}`);
    await execute(check);
    throw new Error('the migration ran');
  });
}

async function checkTakesWhatTheReplacedRefuses(db: EmptyDatabase, plant: string) {
  const planted = `${plant}; set local session authorization R`;
  await expect(runCheck(db, planted, readFileSync(REPLACED, 'utf8'))).rejects.toThrow(
    'an API role may reach public through',
  );
  await expect(runCheck(db, planted)).rejects.toThrow(/^the migration ran$/u);
}

async function checkRestoredPath(db: EmptyDatabase) {
  await expect(
    db.admin.transaction(async (execute) => {
      await execute('set local search_path = public, pg_catalog');
      await execute(readFileSync(CHECK, 'utf8'));
      const [row] = await execute<{ path: string }>(
        `select current_setting('search_path') as path`,
      );
      expect(row?.path).toBe('public, pg_catalog');
      throw new Error('the migration ran');
    }),
  ).rejects.toThrow(/^the migration ran$/u);
}

async function checkWithoutApiRoles(db: EmptyDatabase) {
  const absent = `_absent_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const check = readFileSync(CHECK, 'utf8').replaceAll(
    /\b(anon|authenticated|service_role)\b/gu,
    `$1${absent}`,
  );
  await expect(
    runCheck(db, `${TABLE}; grant select on R_s.objects to public`, check),
  ).rejects.toThrow(/^the migration ran$/u);
}

// eslint-disable-next-line max-lines-per-function -- one isolated hosted database's cases
describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'API-accessible platform row security',
  () => {
    let db: EmptyDatabase;

    beforeAll(async () => {
      db = await createHostedShapedDatabase('hosted_platform_rls');
    }, 240_000);

    afterAll(async () => {
      await db?.drop();
    });

    it.each(REVIEWED_PLATFORM_CASES)('preserves %s', async (_, plant) => {
      await expect(runCheck(db, `${plant}; set local session authorization R`)).rejects.toThrow(
        /^the migration ran$/u,
      );
    });

    it.each(NET_CASES)('preserves %s, which the replaced check refuses', async (_, plant) => {
      await checkTakesWhatTheReplacedRefuses(db, plant);
    });

    it.each([...PLATFORM_DRIFTS, ...NET_DRIFTS])(
      'refuses platform exception drift: %s',
      async (_, plant) => {
        await expect(runCheck(db, `${plant}; set local session authorization R`)).rejects.toThrow(
          'an API role may reach public through',
        );
      },
    );

    it.each(REFUSED_TABLES)('refuses %s while row security is disabled', async (_, plant) => {
      await expect(runCheck(db, plant)).rejects.toThrow('an API role may reach public through');
    });

    it.each(PRESERVED_TABLES)('preserves %s', async (_, plant) => {
      await expect(runCheck(db, plant)).rejects.toThrow(/^the migration ran$/u);
    });

    it('restores the caller search path on a clean check', async () => {
      await checkRestoredPath(db);
    });

    it('leaves a database with no API roles unchanged', async () => {
      await checkWithoutApiRoles(db);
    });
  },
);
