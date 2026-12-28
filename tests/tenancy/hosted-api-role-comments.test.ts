// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Comments on declared API-exposed objects must match the exact reviewed object and text, even when API roles cannot read table data.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment, type EmptyDatabase } from '../support/fresh-database.ts';
import { createHostedShapedDatabase } from './hosted-shaped-database.ts';

const CHECK = new URL(
  '../../migrations/20261213201527_api_roles_exposed_comments_check.sql',
  import.meta.url,
);
const TABLE = `create table public.R_note (id integer constraint R_positive check (id > 0));
  revoke all on public.R_note from public, anon, authenticated, service_role`;

const REFUSED_COMMENTS = [
  [
    'a case-preserving PostgREST schema declaration',
    `create schema "R_Api"; create table "R_Api".note(id int);
      comment on table "R_Api".note is 'short-canary'; set local pgrst.db_schemas = 'public, R_Api'`,
  ],
  [
    'a stored case-preserving PostgREST schema declaration',
    `create schema "R_Api"; create table "R_Api".note(id int);
      comment on table "R_Api".note is 'short-canary'; alter role anon set pgrst.db_schemas = 'public, R_Api'`,
  ],
  [
    'literal quote marks in a PostgREST schema name',
    `create schema """R api"""; create table """R api""".note(id int);
      comment on table """R api""".note is 'short-canary'; set local pgrst.db_schemas = 'public, "R api"'`,
  ],
  ['a short table comment', `${TABLE}; comment on table public.R_note is 'short-canary'`],
  ['a column comment', `${TABLE}; comment on column public.R_note.id is 'short-canary'`],
  [
    'a constraint comment',
    `${TABLE}; comment on constraint R_positive on public.R_note is 'short-canary'`,
  ],
  [
    'a function comment',
    `create function public.R_note() returns int language sql as 'select 1'; comment on function public.R_note() is 'short-canary'`,
  ],
  [
    'a trigger comment',
    `${TABLE}; create function public.R_trigger() returns trigger language plpgsql as 'begin return new; end';
      create trigger R_trigger before insert on public.R_note for each row execute function public.R_trigger();
      comment on trigger R_trigger on public.R_note is 'short-canary'`,
  ],
  [
    'a policy comment',
    `${TABLE}; create policy R_policy on public.R_note using (true);
      comment on policy R_policy on public.R_note is 'short-canary'`,
  ],
  [
    'a rule comment',
    `${TABLE}; create rule R_rule as on insert to public.R_note do instead nothing;
      comment on rule R_rule on public.R_note is 'short-canary'`,
  ],
  ['a schema comment', `comment on schema public is 'short-canary'`],
  ['a changed approved view comment', `comment on view public.live_record_links is 'changed'`],
  [
    'approved text on a different object',
    `${TABLE}; comment on table public.R_note is 'The record links that have not ended: the application''s only way to read or write links.'`,
  ],
  [
    'approved text on a different overload',
    `create function public.contact_link_set_role(uuid, integer) returns int language sql as 'select 1';
      comment on function public.contact_link_set_role(uuid, integer) is 'Sets a live contact link''s role in the caller''s business.'`,
  ],
  [
    'a declared additional API schema',
    `create schema R_api; create table R_api.note(id int);
      comment on table R_api.note is 'short-canary'; set local pgrst.db_schemas = 'public, R_api'`,
  ],
  [
    'a stored API-schema declaration',
    `create schema R_api; create table R_api.note(id int);
      comment on table R_api.note is 'short-canary'; alter role anon set pgrst.db_schemas = 'public, R_api'`,
  ],
  [
    'a quoted additional API schema',
    `create schema "R api"; create table "R api".note(id int);
      comment on table "R api".note is 'short-canary'; set local pgrst.db_schemas = 'public, "R api"'`,
  ],
  [
    'an authenticator API-schema declaration',
    `create schema R_api; create table R_api.note(id int); comment on table R_api.note is 'short-canary';
        do $$ begin if not exists(select 1 from pg_roles where rolname='authenticator') then create role authenticator login; end if; end $$;
        alter role authenticator set pgrst.db_schemas = 'public, R_api'`,
  ],
  [
    'an authenticator database-specific declaration',
    `create schema R_api; create table R_api.note(id int); comment on table R_api.note is 'short-canary';
        do $$ begin if not exists(select 1 from pg_roles where rolname='authenticator') then create role authenticator login; end if;
        execute format('alter role authenticator in database %I set pgrst.db_schemas = %L', current_database(), 'public, R_api'); end $$`,
  ],
  [
    'a database API-schema declaration',
    `create schema R_api; create table R_api.note(id int); comment on table R_api.note is 'short-canary';
        do $$ begin execute format('alter database %I set pgrst.db_schemas = %L', current_database(), 'public, R_api'); end $$`,
  ],
  [
    'a GraphQL API-role search path',
    `create schema R_api; create table R_api.note(id int); comment on table R_api.note is 'short-canary';
        alter role authenticated set search_path = R_api, public`,
  ],
  [
    'a GraphQL user schema',
    `create schema anon; create table anon.note(id int); comment on table anon.note is 'short-canary';
        alter role anon set search_path = "$user", public`,
  ],
  [
    'a quoted comma in an exposed schema name',
    `create schema "R,api"; create table "R,api".note(id int); comment on table "R,api".note is 'short-canary';
        set local pgrst.db_schemas = 'public, "R,api"'`,
  ],
  ['a malformed API-schema declaration', `set local pgrst.db_schemas = 'public,,broken'`],
  [
    'an API schema behind Unicode whitespace that PostgREST strips',
    `create schema R_api; create table R_api.note(id int);
      comment on table R_api.note is 'short-canary'; set local pgrst.db_schemas = E'public, \\u00A0R_api'`,
  ],
  [
    'the singular API-schema alias',
    `create schema R_api; create table R_api.note(id int);
      comment on table R_api.note is 'short-canary'; set local pgrst.db_schema = 'public, R_api'`,
  ],
  [
    'a PostgREST extra search path',
    `create schema R_api; create table R_api.note(id int);
      comment on table R_api.note is 'short-canary'; alter role anon set pgrst.db_extra_search_path = 'public, R_api'`,
  ],
];

const PRESERVED_COMMENTS = [
  [
    'SQL case folding for an unquoted search-path name',
    `create schema "R_Api"; create table "R_Api".note(id int);
      comment on table "R_Api".note is 'outside-scope'; alter role anon set search_path = R_Api, public`,
  ],
  ['all reviewed comments', 'select 1'],
  ['a removed approved comment', 'comment on view public.live_record_links is null'],
  ['an uncommented new object', TABLE],
  [
    'a comment outside the declared API schemas',
    `create schema R_private; create table R_private.note(id int); comment on table R_private.note is 'outside-scope'`,
  ],
];

async function proveColumnCommentRefused(db: EmptyDatabase) {
  const name = `comment_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const attempt = db.admin.transaction(async (execute) => {
    await execute(
      `${TABLE}; comment on column public.R_note.id is 'short-canary'`.replaceAll('R', name),
    );
    await execute('set local role anon');
    const [row] = await execute<{
      allowed: boolean;
      comment: string;
    }>(`select has_table_privilege(current_user, 'public.${name}_note', 'select') as allowed,
        col_description('public.${name}_note'::regclass, 1) as comment`);
    expect(row).toEqual({ allowed: false, comment: 'short-canary' });
    await execute('reset role');
    await execute(readFileSync(CHECK, 'utf8'));
    throw new Error('the migration ran');
  });
  await expect(attempt).rejects.toThrow('unreviewed API-exposed comment');
  await expect(attempt).rejects.not.toThrow('short-canary');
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

// eslint-disable-next-line max-lines-per-function -- one isolated hosted database's cases
describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'comments on API-exposed objects',
  () => {
    let db: EmptyDatabase;
    beforeAll(async () => {
      db = await createHostedShapedDatabase('hosted_comments');
    }, 240_000);
    afterAll(async () => {
      await db?.drop();
    });

    async function run(plant: string, check = readFileSync(CHECK, 'utf8')) {
      const role = `comment_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
      await db.admin.transaction(async (execute) => {
        await execute(`create role ${role} nologin; ${plant.replaceAll('R', role)}`);
        await execute(`set local session authorization ${role}`);
        await execute(check);
        throw new Error('the migration ran');
      });
    }

    it.each(REFUSED_COMMENTS)('refuses %s', async (_, plant) => {
      await expect(run(plant)).rejects.toThrow('unreviewed API-exposed comment');
    });

    it('proves a column comment is readable without table privileges, then refuses it without echoing it', async () => {
      await proveColumnCommentRefused(db);
    });

    it.each(PRESERVED_COMMENTS)('preserves %s', async (_, plant) => {
      await expect(run(plant)).rejects.toThrow(/^the migration ran$/u);
    });

    it('restores the caller search path', async () => {
      await checkRestoredPath(db);
    });

    it('does nothing without API roles', async () => {
      const absent = `_absent_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
      const check = readFileSync(CHECK, 'utf8').replaceAll(
        /\b(anon|authenticated|service_role)\b/gu,
        `$1${absent}`,
      );
      await expect(run(`comment on schema public is 'short-canary'`, check)).rejects.toThrow(
        /^the migration ran$/u,
      );
    });
  },
);
