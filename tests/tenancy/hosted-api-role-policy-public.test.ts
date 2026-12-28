// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: On a hosted-shaped database, outside row-security policies cannot reveal public values through differently owned views or callable definers, including column and member grants; unrelated and inaccessible policies pass.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment, type EmptyDatabase } from '../support/fresh-database.ts';
import { createHostedShapedDatabase } from './hosted-shaped-database.ts';

const CHECK = new URL(
  '../../migrations/20261213171315_api_roles_routine_policy_reach_check.sql',
  import.meta.url,
);
const PLANT = `create role R_owner nologin; create role R_view nologin;
  create schema R_s; grant usage on schema R_s to public;
  create table public.R_secret (visible boolean not null);
  revoke all on public.R_secret from public, anon, authenticated, service_role;
  insert into public.R_secret values (true);
  grant select on public.R_secret to R_view;
  grant usage on schema public to R_view;
  create table R_s.carrier (id integer not null);
  insert into R_s.carrier values (1);
  alter table R_s.carrier owner to R_owner;
  alter table R_s.carrier enable row level security;
  create policy read_secret on R_s.carrier for select to public
    using (exists (select 1 from public.R_secret where visible));
  grant select on R_s.carrier to R_view;
  create view R_s.exposed as select id from R_s.carrier;
  alter view R_s.exposed owner to R_view`;

const REFUSED_POLICIES = [
  [
    'a pinned built-in policy routine using the view owner file grant',
    `${PLANT}; grant execute on function pg_catalog.pg_read_binary_file(text) to R_view;
         alter policy read_secret on R_s.carrier using (pg_catalog.pg_read_binary_file('/tmp/policy-canary') is not null);
         grant select on R_s.exposed to anon`,
  ],
  [
    'a pinned built-in policy routine using the view owner predefined membership',
    `${PLANT}; grant pg_read_server_files to R_view;
         alter policy read_secret on R_s.carrier using (pg_catalog.pg_read_binary_file('/tmp/policy-canary') is not null);
         grant select on R_s.exposed to anon`,
  ],
  [
    'an INSERT-only view whose WITH CHECK calls an invoker routine',
    `${PLANT}; alter policy read_secret on R_s.carrier using (true);
         create function R_s.hidden_read() returns boolean language sql
           as 'select visible from public.R_secret limit 1';
         create policy write_secret on R_s.carrier for insert to public
           with check (R_s.hidden_read());
         grant insert on R_s.carrier to R_view; grant insert on R_s.exposed to anon`,
  ],
  [
    'a policy operator backed by an invoker routine',
    `${PLANT}; create function R_s.hidden_compare(integer, integer) returns boolean language sql
           as 'select visible from public.R_secret limit 1';
         create operator R_s.=== (function = R_s.hidden_compare, leftarg = integer, rightarg = integer);
         alter policy read_secret on R_s.carrier using (id operator(R_s.===) 1);
         grant select on R_s.exposed to anon`,
  ],
  [
    'a policy calling an invoker routine under the view owner',
    `${PLANT}; create function R_s.hidden_read() returns boolean language sql
           as 'select visible from public.R_secret limit 1';
         alter policy read_secret on R_s.carrier using (R_s.hidden_read());
         grant select on R_s.exposed to anon`,
  ],
  [
    'a policy invoker routine reached through nested differently owned views',
    `${PLANT}; create function R_s.hidden_read() returns boolean language sql
           as 'select visible from public.R_secret limit 1';
         alter policy read_secret on R_s.carrier using (R_s.hidden_read());
         grant select on R_s.exposed to R;
         create view R_s.outer_view as select id from R_s.exposed;
         alter view R_s.outer_view owner to R; grant select on R_s.outer_view to anon`,
  ],
  ['a PUBLIC view grant', `${PLANT}; grant select on R_s.exposed to public`],
  ['an authenticated view grant', `${PLANT}; grant select on R_s.exposed to authenticated`],
  ['a service-role view grant', `${PLANT}; grant select on R_s.exposed to service_role`],
  ['a column-only view grant', `${PLANT}; grant select (id) on R_s.exposed to anon`],
  [
    'a SET-only member view grant',
    `${PLANT}; grant select on R_s.exposed to R; grant R to anon with inherit false, set true`,
  ],
  [
    'two views above the policy',
    `${PLANT}; create view R_s.outer_view as select id from R_s.exposed;
       alter view R_s.outer_view owner to R_view; grant select on R_s.outer_view to anon`,
  ],
  [
    'a policy reading public through another view',
    `${PLANT}; create view R_s.source as select visible from public.R_secret;
       alter view R_s.source owner to R_view;
       alter policy read_secret on R_s.carrier
         using (exists (select 1 from R_s.source where visible));
       grant select on R_s.exposed to anon`,
  ],
  [
    'a definer owner granted only the policy-backed view',
    `${PLANT}; grant select on R_s.exposed to R;
       create function R_s.read_view() returns int language sql security definer
         as 'select count(*)::int from R_s.exposed';
       alter function R_s.read_view() owner to R`,
  ],
  [
    'a WITH CHECK policy behind a writable view',
    `${PLANT}; create policy write_secret on R_s.carrier for insert to public
         with check (exists (select 1 from public.R_secret where visible));
       grant insert on R_s.carrier to R_view; grant insert on R_s.exposed to anon`,
  ],
];

const PRESERVED_POLICIES = [
  ['the clean migrated catalogue', 'select 1'],
  ['a non-superuser migrator', 'set local role R'],
  ['a policy-backed view with no API access', PLANT],
  [
    'an unrelated API view beside an unreachable policy',
    `${PLANT}; create view R_s.unrelated as select 1 as id;
       alter view R_s.unrelated owner to R; grant select on R_s.unrelated to anon`,
  ],
  [
    'an API view whose policy reads only outside public',
    `${PLANT}; create table R_s.safe (visible boolean); grant select on R_s.safe to R_view;
       alter policy read_secret on R_s.carrier
         using (exists (select 1 from R_s.safe where visible));
       grant select on R_s.exposed to anon`,
  ],
];

async function runCheck(db: EmptyDatabase, plant: string, check = readFileSync(CHECK, 'utf8')) {
  const role = `policy_public_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  await db.admin.transaction(async (execute) => {
    await execute(`create role ${role} nologin; ${plant.replaceAll('R', role)}`);
    await execute(check);
    throw new Error('the migration ran');
  });
}

async function proveHiddenValueRefused(db: EmptyDatabase) {
  const role = `policy_read_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  await expect(
    db.admin.transaction(async (execute) => {
      await execute(`${PLANT}; grant select on R_s.exposed to anon`.replaceAll('R', role));
      const [rights] = await execute<{ secret: boolean; carrier: boolean }>(
        `select has_table_privilege('anon', 'public.${role}_secret', 'select') as secret,
                  has_table_privilege('anon', '${role}_s.carrier', 'select') as carrier`,
      );
      expect(rights).toEqual({ secret: false, carrier: false });
      await execute('set local role anon');
      expect(await execute(`select id from ${role}_s.exposed`)).toEqual([{ id: 1 }]);
      await execute('reset role');
      await execute(`update public.${role}_secret set visible = false`);
      await execute('set local role anon');
      expect(await execute(`select id from ${role}_s.exposed`)).toEqual([]);
      await execute('reset role');
      await execute(readFileSync(CHECK, 'utf8'));
      throw new Error('the migration ran');
    }),
  ).rejects.toThrow('an API role may reach public through');
}

// eslint-disable-next-line max-lines-per-function -- one isolated hosted database's cases
describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'public reads through outside policies',
  () => {
    let db: EmptyDatabase;

    beforeAll(async () => {
      db = await createHostedShapedDatabase('hosted_policy_public');
    }, 240_000);

    afterAll(async () => {
      await db?.drop();
    });

    it('refuses a view whose policy reveals a hidden public value using a different owner', async () => {
      await proveHiddenValueRefused(db);
    });

    it.each(REFUSED_POLICIES)('refuses %s', async (_, plant) => {
      await expect(runCheck(db, plant)).rejects.toThrow('an API role may reach public through');
    });

    it.each(PRESERVED_POLICIES)('preserves %s', async (_, plant) => {
      await expect(runCheck(db, plant)).rejects.toThrow(/^the migration ran$/u);
    });

    it('leaves a database with no API roles unchanged', async () => {
      const absent = `_absent_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
      const check = readFileSync(CHECK, 'utf8').replaceAll(
        /\b(anon|authenticated|service_role)\b/gu,
        `$1${absent}`,
      );
      await expect(
        runCheck(db, `${PLANT}; grant select on R_s.exposed to public`, check),
      ).rejects.toThrow(/^the migration ran$/u);
    });
  },
);
