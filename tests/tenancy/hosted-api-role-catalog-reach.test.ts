// SPDX-License-Identifier: AGPL-3.0-only
//
// Reach into `public` through a `pg_catalog` relation, on a database shaped as
// a hosted project (`hosted-shaped-database.ts`). `pg_statistic` holds sampled
// values of every analysed column (most common values, histogram bounds),
// whatever the grants on the table they came from; the server keeps it, and
// the columns of `pg_subscription` that hold a connection string, from
// everyone but their owner. A grant on such a relation, or on a column of one,
// to an API role (`anon`, `authenticated`, `service_role`) or a role one is a
// member of shows `public`'s rows around every grant and policy on them, and
// so does a grant to PUBLIC beyond what the server started with
// (`pg_init_privs`, else the default). The same holds for a TOAST table, which
// keeps a row's larger values out of line: `pg_statistic`'s keeps its larger
// samples, and a `public` table's keeps that table's own. Only a superuser can
// make one, so each case is planted as one, then rolled back.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment, type EmptyDatabase } from '../support/fresh-database.ts';
import { createHostedShapedDatabase } from './hosted-shaped-database.ts';

const CHECK = new URL(
  '../../migrations/20261209005000_api_roles_catalog_relation_check.sql',
  import.meta.url,
);
const ROUTE = 'an API role may reach public through a pg_catalog relation the server withholds';
const VIEW_ROUTE =
  'an API role may reach public through a view of a pg_catalog relation the server withholds';

/** A planted role's mark: a capital R standing alone or before `_`. */
const PLANTED = /\bR(?=\b|_)/gu;

const serverUrl = databaseUrlFromEnvironment();

/** What the check raised, or `the migration ran` when it passed. */
async function outcome(db: EmptyDatabase, plant: string, check = readFileSync(CHECK, 'utf8')) {
  const failure = await db.admin
    .transaction(async (execute) => {
      await execute(plant);
      await execute(check);
      throw new Error('the migration ran');
    })
    .catch((error: unknown) => error);
  const { message, detail } = failure as { message?: string; detail?: string };
  return { message: String(message), detail: String(detail) };
}

// eslint-disable-next-line max-lines-per-function -- one hosted database's cases
describe.skipIf(serverUrl === undefined)('API-role reach through pg_catalog relations', () => {
  let db: EmptyDatabase;

  beforeAll(async () => {
    db = await createHostedShapedDatabase('hosted_api_catalog');
  }, 240_000);

  afterAll(async () => {
    await db?.drop();
  });

  // Plants are lower case: every capital R standing alone or before `_` names
  // a role (or table) made for the case. Each refusal names the relation (or
  // column) and the role in its detail.
  it.each([
    [
      'SELECT on pg_statistic to an API role',
      'grant select on pg_catalog.pg_statistic to anon',
      ['pg_catalog.pg_statistic', 'SELECT', 'anon'],
    ],
    [
      'any other privilege on pg_statistic to an API role',
      'grant update on pg_catalog.pg_statistic to service_role',
      ['pg_catalog.pg_statistic', 'UPDATE', 'service_role'],
    ],
    [
      'a column of pg_statistic to an API role',
      'grant select (stavalues1) on pg_catalog.pg_statistic to authenticated',
      ['pg_catalog.pg_statistic.stavalues1', 'SELECT', 'authenticated'],
    ],
    [
      'a relation the server shows everyone, for a privilege it does not, to an API role',
      'grant select, insert on pg_catalog.pg_description to anon',
      ['pg_catalog.pg_description', 'INSERT', 'anon'],
    ],
    [
      'pg_statistic to a role an API role is a member of',
      'create role R nologin; grant select on pg_catalog.pg_statistic to R; grant R to service_role',
      ['pg_catalog.pg_statistic', 'SELECT', 'R', 'service_role'],
    ],
    [
      'pg_statistic to a role an API role joins with neither SET nor INHERIT',
      `create role R nologin; grant select on pg_catalog.pg_statistic to R;
       grant R to anon with admin true, inherit false, set false`,
      ['pg_catalog.pg_statistic', 'R', 'anon'],
    ],
    [
      'pg_statistic to a role an API role is a member of through another',
      `create role R nologin; create role R_mid nologin; grant select (stanullfrac) on pg_catalog.pg_statistic to R;
       grant R to R_mid; grant R_mid to authenticated`,
      ['pg_catalog.pg_statistic.stanullfrac', 'R', 'authenticated'],
    ],
    [
      'pg_statistic to PUBLIC',
      'grant select on pg_catalog.pg_statistic to public',
      ['pg_catalog.pg_statistic', 'SELECT', 'PUBLIC'],
    ],
    [
      "pg_subscription's connection string to PUBLIC, beyond its other columns",
      'grant select (subconninfo) on pg_catalog.pg_subscription to public',
      ['pg_catalog.pg_subscription.subconninfo', 'SELECT', 'PUBLIC'],
    ],
    [
      'a privilege PUBLIC did not start with, on a relation it may read',
      'grant insert on pg_catalog.pg_description to public',
      ['pg_catalog.pg_description', 'INSERT', 'PUBLIC'],
    ],
    [
      'a relation the server did not start with, to PUBLIC',
      `set local allow_system_table_mods = on;
       create table pg_catalog.R_t (id int); grant select on pg_catalog.R_t to public`,
      ['pg_catalog.R_t', 'SELECT', 'PUBLIC'],
    ],
    [
      'a grant to PUBLIC an extension recorded as its own start, not the server',
      `set local allow_system_table_mods = on;
       create table pg_catalog.R_t (id int); grant select on pg_catalog.R_t to public;
       insert into pg_catalog.pg_init_privs (objoid, classoid, objsubid, privtype, initprivs)
         select oid, 'pg_class'::regclass, 0, 'e', relacl from pg_class where oid = 'pg_catalog.R_t'::regclass`,
      ['pg_catalog.R_t', 'SELECT', 'PUBLIC'],
    ],
    [
      "pg_statistic's TOAST table, which keeps its larger sampled values, to an API role",
      `do $d$ begin execute format('grant select on %s to anon',
         (select reltoastrelid::regclass from pg_class where oid = 'pg_catalog.pg_statistic'::regclass)); end $d$`,
      ['pg_toast.pg_toast_', 'pg_catalog.pg_statistic', 'SELECT', 'anon'],
    ],
    [
      "a public table's TOAST table, which keeps its larger values, to PUBLIC",
      `create table public.R_big (id int, body text);
       do $d$ begin execute format('grant select on %s to public',
         (select reltoastrelid::regclass from pg_class where oid = 'public.R_big'::regclass)); end $d$`,
      ['pg_toast.pg_toast_', 'public.R_big', 'SELECT', 'PUBLIC'],
    ],
    [
      'pg_statistic to a role named like PUBLIC, which the detail quotes',
      `create role "PUBLIC" nologin; grant select on pg_catalog.pg_statistic to "PUBLIC";
       grant "PUBLIC" to anon`,
      ['pg_catalog.pg_statistic: SELECT to "PUBLIC", joined by anon'],
    ],
    [
      'an information_schema view of user mapping options to an API role',
      'grant select on information_schema._pg_user_mappings to anon',
      ['information_schema._pg_user_mappings: SELECT to anon'],
    ],
  ])('fails the check on %s', async (_, plant, named) => {
    const role = `planted_api_catalog_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const { message, detail } = await outcome(db, plant.replaceAll(PLANTED, role));
    expect(message).toBe(ROUTE);
    for (const name of named) expect(detail).toContain(name.replaceAll(PLANTED, role));
  });

  // A view, materialized view or rule reads as its owner, and hosted `postgres`
  // is a member of `pg_read_all_data`, so it may read every relation the
  // server withholds. R stands for it: a role in `pg_read_all_data`.
  it.each([
    [
      'a view elsewhere over pg_statistic, owned by a role that may read it',
      `create role R nologin; grant pg_read_all_data to R; create schema R_s;
       create view R_s.v as select starelid, stavalues1::text as v from pg_catalog.pg_statistic;
       alter view R_s.v owner to R; grant usage on schema R_s to anon; grant select on R_s.v to anon`,
      ['R_s.v reads pg_catalog.pg_statistic as R'],
    ],
    [
      'a materialized view elsewhere over pg_authid',
      `create schema R_s;
       create materialized view R_s.m as select rolname, rolpassword from pg_catalog.pg_authid with no data;
       grant usage on schema R_s to authenticated; grant select on R_s.m to authenticated`,
      ['R_s.m reads pg_catalog.pg_authid'],
    ],
    [
      'a rule on a table elsewhere that reads pg_authid',
      `create schema R_s; create table R_s.t (id int); create table R_s.log (n name);
       create rule R_r as on insert to R_s.t do also insert into R_s.log select rolname from pg_catalog.pg_authid;
       grant usage on schema R_s to anon; grant insert on R_s.t to anon`,
      ['R_s.t reads pg_catalog.pg_authid'],
    ],
    [
      'a rule elsewhere whose condition alone reads pg_statistic, doing nothing',
      `create schema R_s; create table R_s.probe (relid oid, att int2);
       create rule R_r as on insert to R_s.probe
         where (select s.stavalues1::text from pg_catalog.pg_statistic s
                 where s.starelid = new.relid and s.staattnum = new.att limit 1) is not null
         do instead nothing;
       grant usage on schema R_s to anon; grant insert on R_s.probe to anon`,
      ['R_s.probe reads pg_catalog.pg_statistic'],
    ],
    [
      "a public view over pg_statistic's TOAST table",
      `do $d$ begin execute format('create view public.R_v as select chunk_id from %s',
         (select reltoastrelid::regclass from pg_class where oid = 'pg_catalog.pg_statistic'::regclass)); end $d$`,
      ['public.R_v reads pg_toast.pg_toast_'],
    ],
    [
      'a view elsewhere over pg_shadow, a pg_catalog view of password hashes',
      'create schema R_s; create view R_s.v as select usename, passwd from pg_catalog.pg_shadow',
      ['R_s.v reads pg_catalog.pg_shadow'],
    ],
    [
      'a view elsewhere over an information_schema view of user mapping options',
      `create schema R_s;
       create view R_s.v as select authorization_identifier, umoptions from information_schema._pg_user_mappings;
       grant usage on schema R_s to anon; grant select on R_s.v to anon`,
      ['R_s.v reads information_schema._pg_user_mappings'],
    ],
  ])('fails the check on %s', async (_, plant, named) => {
    const role = `planted_api_catalog_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const { message, detail } = await outcome(db, plant.replaceAll(PLANTED, role));
    expect(message).toBe(VIEW_ROUTE);
    for (const name of named) expect(detail).toContain(name.replaceAll(PLANTED, role));
  });

  it('passes the check on the migrated database with nothing planted', async () => {
    const failure = await db.admin
      .transaction(async (execute) => {
        await execute(readFileSync(CHECK, 'utf8'));
        const [row] = await execute<{ path: string }>(
          `select current_setting('search_path') as path`,
        );
        throw new Error(`the migration ran; search_path ${String(row?.path)}`);
      })
      .catch((error: unknown) => error);
    expect(String((failure as Error).message)).toBe(
      'the migration ran; search_path "$user", public',
    );
  });

  it('puts back the search_path a migration before it set', async () => {
    const failure = await db.admin
      .transaction(async (execute) => {
        await execute('set local search_path = public, pg_catalog');
        await execute(readFileSync(CHECK, 'utf8'));
        const [row] = await execute<{ path: string }>(
          `select current_setting('search_path') as path`,
        );
        throw new Error(`the migration ran; search_path ${String(row?.path)}`);
      })
      .catch((error: unknown) => error);
    expect(String((failure as Error).message)).toBe(
      'the migration ran; search_path public, pg_catalog',
    );
  });

  it.each([
    [
      'PUBLIC losing what the server gave it',
      'revoke select on pg_catalog.pg_description from public',
    ],
    [
      'a role no API role is a member of',
      'create role R nologin; grant select on pg_catalog.pg_statistic to R',
    ],
    ['an API role a member of nothing new', 'create role R nologin; grant anon to R'],
    [
      'a view elsewhere over pg_class and pg_stats, which everyone may read',
      `create schema R_s;
       create view R_s.v as select c.relname, s.attname from pg_catalog.pg_class c
         join pg_catalog.pg_stats s on s.tablename = c.relname;
       grant usage on schema R_s to anon; grant select on R_s.v to anon`,
    ],
  ])('passes the check on %s', async (_, plant) => {
    const role = `planted_api_catalog_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const { message } = await outcome(db, plant.replaceAll(PLANTED, role));
    expect(message).toBe('the migration ran');
  });

  it('passes the check where no API role exists, whatever PUBLIC holds', async () => {
    const absent = `_absent_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const text = readFileSync(CHECK, 'utf8').replaceAll(
      /\b(anon|authenticated|service_role)\b/gu,
      `$1${absent}`,
    );
    const { message } = await outcome(
      db,
      `grant select on pg_catalog.pg_statistic to public;
       grant select (subconninfo) on pg_catalog.pg_subscription to public`,
      text,
    );
    expect(message).toBe('the migration ran');
  });
});
