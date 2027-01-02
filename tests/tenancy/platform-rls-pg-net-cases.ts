// SPDX-License-Identifier: AGPL-3.0-only
// The pg_net cases of `hosted-api-role-platform-rls.test.ts`. `R` stands for the test's own role.

type Cases = readonly (readonly string[])[];

export const PLATFORM_ROLES = `do $$ begin
  if not exists(select 1 from pg_roles where rolname='supabase_admin') then create role supabase_admin nologin superuser; end if;
  if not exists(select 1 from pg_roles where rolname='supabase_realtime_admin') then create role supabase_realtime_admin nologin; end if;
end $$`;

const SCHEMA = `${PLATFORM_ROLES}; create schema net; grant usage on schema net to public`;
/** As pg_net 0.20 makes them: the platform's own, every table right to PUBLIC, no row security. */
const table = (name: string, kind = '') => `create table ${name}(id bigint) ${kind};
  alter table ${name} owner to supabase_admin;
  set local role supabase_admin; grant all on ${name} to public; reset role`;
const TABLES = `${SCHEMA}; ${table('net.http_request_queue')}; ${table('net._http_response')}`;
/** The extension's own row: plain Postgres has no pg_net to create. */
const extension = (name: string, owner: string) => `insert into pg_extension
    (oid, extname, extowner, extnamespace, extrelocatable, extversion)
  select pg_nextoid('pg_extension', 'oid', 'pg_extension_oid_index'), '${name}', o.oid, n.oid, false, '0'
    from pg_roles o, pg_namespace n where o.rolname = '${owner}' and n.nspname = 'public'`;
const member = (name: string, of = 'pg_net') => `alter extension ${of} add table ${name}`;
const MEMBERS = `${member('net.http_request_queue')}; ${member('net._http_response')}`;
const PG_NET = `${TABLES}; ${extension('pg_net', 'supabase_admin')}; ${MEMBERS}`;

export const NET_CASES: Cases = [
  ['both pg_net tables', PG_NET],
  [
    'the pg_net queue alone',
    `${SCHEMA}; ${table('net.http_request_queue')};
    ${extension('pg_net', 'supabase_admin')}; ${member('net.http_request_queue')}`,
  ],
];
export const NET_DRIFTS: Cases = [
  ['the two tables without the extension', TABLES],
  [
    'the two tables beside the extension, not of it',
    `${TABLES}; ${extension('pg_net', 'supabase_admin')}`,
  ],
  [
    'one of the two tables not of the extension',
    `${PG_NET}; alter extension pg_net drop table net._http_response`,
  ],
  ['a pg_net of another owner', `${TABLES}; ${extension('pg_net', 'R')}; ${MEMBERS}`],
  [
    'the two tables of another extension',
    `${TABLES}; ${extension('pg_net', 'supabase_admin')}; ${extension('pg_other', 'supabase_admin')};
    ${member('net.http_request_queue', 'pg_other')}; ${member('net._http_response', 'pg_other')}`,
  ],
  [
    'a partitioned table under the queue name',
    `${SCHEMA}; ${table('net.http_request_queue', 'partition by list (id)')};
    ${extension('pg_net', 'supabase_admin')}; ${member('net.http_request_queue')}`,
  ],
  [
    'a third table of the extension',
    `${PG_NET}; ${table('net.another')}; ${member('net.another')}`,
  ],
  [
    'a table of the same name in another schema',
    `${PG_NET}; create schema R_s; ${table('R_s.http_request_queue')}; ${member('R_s.http_request_queue')}`,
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
    ['http_request_queue', '_http_response'].map((name) => [
      `${name} without PUBLIC ${right}`,
      `${PG_NET}; revoke ${right} on net.${name} from public`,
    ]),
  ),
  ['an extra queue grantee', `${PG_NET}; grant select on net.http_request_queue to anon`],
  ['an extra answer grantee', `${PG_NET}; grant select on net._http_response to service_role`],
  [
    'a column grant in place of a table right',
    `${PG_NET}; revoke select on net.http_request_queue from public;
    grant select(id) on net.http_request_queue to public`,
  ],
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
  [
    'another table open beside them',
    `${PG_NET}; create schema R_s; create table R_s.objects(id int); grant select on R_s.objects to public`,
  ],
];
