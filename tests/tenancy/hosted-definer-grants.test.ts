// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: with a hosted project's default grants in place before the migrations, no API role holds execute on a public security definer but the Realtime receive checks for authenticated, and the application's own paths still reach theirs
//
// #2657: every security definer function in `public`, on a database shaped as a hosted project. A
// hosted project grants execute on each new function in `public` to its API roles (`anon`,
// `authenticated`, `service_role`) by default; a migration that revokes from `public` alone leaves
// that grant in place. Here the Realtime shim, the three roles and that default are in place before
// every migration runs, so each definer is asked of the roles exactly as a hosted project holds
// them. The class proof: a new definer whose migration does not revoke from the API roles by name
// fails this suite.
//
// The application's own paths reach these definers through its own roles, never
// an API role, so they are asked again here after the revoke, as the
// application calls them.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../packages/core-records/src/tenancy/migrate.ts';
import { factorLoginLiveElsewhere } from '../../packages/core-records/src/identity/factor-elsewhere.ts';
import {
  createEmptyDatabase,
  databaseUrlFromEnvironment,
  type EmptyDatabase,
} from '../support/fresh-database.ts';
import { insertBusiness } from '../identity/fixture.ts';
import { classify, describeOutcome } from './restricted-calls-cases.ts';

const SHIM = readFileSync(new URL('../support/realtime-shim.sql', import.meta.url), 'utf8');

const API_ROLES = ['anon', 'authenticated', 'service_role'] as const;
type ApiRole = (typeof API_ROLES)[number];

/**
 * As a hosted project has them: `anon` and `service_role` beside the shim's
 * `authenticated`, made where absent and able to log in like the shim's, so the
 * cluster's role census classes them as outsiders; and execute on every new
 * function in `public` for all three.
 */
const HOSTED_ROLES = `
do $$
declare
  api_role text;
begin
  foreach api_role in array array['anon', 'service_role'] loop
    begin
      if not exists (select 1 from pg_roles where rolname = api_role) then
        execute format('create role %I login', api_role);
      end if;
    exception
      when duplicate_object or unique_violation then null;
    end;
  end loop;
end;
$$;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
`;

/**
 * The only API-role execute the contract names, by signature as the catalogue
 * prints it (`public` is on the path), is the carriage check. Live updates use
 * a separate receiver role. Every other definer is the owner's, the application's
 * or a named role's alone.
 */
const API_CONTRACT: Readonly<Record<string, readonly ApiRole[]>> = {
  'ops_carry_may_join(text)': ['authenticated'],
};

/** The application's own roles on the definers it calls (migrations' grants). */
const APPLICATION_CONTRACT: readonly (readonly [string, string])[] = [
  ['public.enrolment_token_find(text)', 'ops_astro_app'],
  ['public.factor_login_live_elsewhere(uuid)', 'ops_astro_app'],
  ['public.login_address_held_elsewhere(text)', 'ops_astro_app'],
  ['public.model_route_room(text,integer)', 'ops_astro_broker'],
  ['public.password_reset_token_find(text)', 'ops_astro_app'],
  ['public.take_lease(uuid,uuid,uuid,uuid,uuid,timestamp with time zone,text)', 'ops_astro_app'],
];

/** The migration under test, run again by the cases that plant what it must refuse. */
const REVOKE = readFileSync(
  new URL('../../migrations/20261207200000_definer_api_roles_revoke.sql', import.meta.url),
  'utf8',
);

const NO_BUSINESS = '00000000-0000-0000-0000-000000000000';

const serverUrl = databaseUrlFromEnvironment();

interface Definer {
  readonly fn: string;
  readonly trigger: boolean;
  readonly args: readonly string[];
}

// eslint-disable-next-line max-lines-per-function -- one hosted database's cases
describe.skipIf(serverUrl === undefined)('every public security definer, hosted-shaped', () => {
  let db: EmptyDatabase;
  let definers: readonly Definer[];

  beforeAll(async () => {
    db = await createEmptyDatabase({ part: 'hosted_definers' });
    await db.admin.transaction(async (execute) => {
      await execute(SHIM);
      await execute(HOSTED_ROLES);
      // The default is live before any migration: a function made now is the API roles'.
      await execute(
        'create function public.hosted_default_probe() returns int language sql as $$ select 1 $$',
      );
      const [probe] = await execute<{ ok: boolean }>(
        `select bool_and(has_function_privilege(r, 'public.hosted_default_probe()', 'execute')) as ok
           from unnest(array['anon', 'authenticated', 'service_role']) as r`,
      );
      if (probe?.ok !== true) throw new Error('the hosted default is not in place');
      await execute('drop function public.hosted_default_probe()');
    });
    await migrate(db.admin, 'migrations');
    definers = await db.admin.execute<Definer>(
      `select p.oid::regprocedure::text as fn, p.prorettype = 'trigger'::regtype as trigger,
              coalesce((select array_agg(format_type(t, null) order by i)
                          from unnest(p.proargtypes) with ordinality as a(t, i)), '{}') as args
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.prokind = 'f' and p.prosecdef
        order by 1`,
    );
  }, 240_000);

  afterAll(async () => {
    await db?.drop();
  });

  it('finds the definers to ask', () => {
    expect(definers.length).toBeGreaterThan(15);
  });

  it('grants no API role execute on a public security definer but as the contract names', async () => {
    const rows = await db.admin.execute<{ fn: string; role: ApiRole }>(
      `select p.oid::regprocedure::text as fn, r.role
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
              unnest(array['anon', 'authenticated', 'service_role']) as r(role)
        where n.nspname = 'public' and p.prokind = 'f' and p.prosecdef
          and has_function_privilege(r.role, p.oid, 'execute')
        order by 1, 2`,
    );
    const expected = Object.entries(API_CONTRACT)
      .flatMap(([fn, roles]) => roles.map((role) => `${fn} ${role}`))
      .toSorted();
    expect(rows.map((row) => `${row.fn} ${row.role}`)).toStrictEqual(expected);
  });

  it('refuses every call of a public security definer by an API role but as the contract names', async () => {
    const wrong: string[] = [];
    for (const definer of definers) {
      for (const role of API_ROLES) {
        const text = `select public.${definer.fn.replace(/\(.*$/u, '')}(${definer.args.map((type) => `null::${type}`).join(', ')})`;
        let outcome: string;
        try {
          // oxlint-disable-next-line no-await-in-loop -- one call at a time
          await db.admin.transaction(async (execute) => {
            await execute(`set local role ${role}`);
            await execute(text);
            throw new Error('ran');
          });
          outcome = 'committed';
        } catch (error) {
          outcome = (error as Error).message === 'ran' ? 'ran' : describeOutcome(classify(error));
        }
        const allowed = (API_CONTRACT[definer.fn] ?? []).includes(role);
        const expected = allowed ? (definer.trigger ? 'trigger-only' : 'ran') : 'denied';
        if (outcome !== expected)
          wrong.push(`${definer.fn}\t${role}\t${outcome}\texpected ${expected}`);
      }
    }
    expect(wrong).toStrictEqual([]);
  });

  it('keeps a function made after the migrations, revoked from public as a definer is, from the API roles', async () => {
    // Every function starts with Postgres's own execute for public, which each definer's
    // migration revokes; what is left is the hosted default, which must be gone.
    await db.admin.execute(
      'create function public.hosted_later_probe() returns int language sql as $$ select 1 $$',
    );
    await db.admin.execute('revoke all on function public.hosted_later_probe() from public');
    try {
      const rows = await db.admin.execute<{ role: string; may: boolean }>(
        `select r as role, has_function_privilege(r, 'public.hosted_later_probe()', 'execute') as may
           from unnest(array['anon', 'authenticated', 'service_role']) as r order by 1`,
      );
      expect(rows).toEqual([
        { role: 'anon', may: false },
        { role: 'authenticated', may: false },
        { role: 'service_role', may: false },
      ]);
    } finally {
      await db.admin.execute('drop function public.hosted_later_probe()');
    }
  });

  it("keeps the application's own execute on the definers it calls", async () => {
    const rows = await db.admin.execute<{ fn: string; role: string; may: boolean }>(
      `select c.fn, c.role, has_function_privilege(c.role, c.fn, 'execute') as may
         from unnest($1::text[], $2::text[]) as c(fn, role) order by 1`,
      [APPLICATION_CONTRACT.map(([fn]) => fn), APPLICATION_CONTRACT.map(([, role]) => role)],
    );
    expect(rows.filter((row) => !row.may)).toStrictEqual([]);
    expect(rows).toHaveLength(APPLICATION_CONTRACT.length);
  });

  it('answers the password reset lookup through the application, as the reset asks it', async () => {
    const rows = await db.app.withBusiness(
      NO_BUSINESS,
      async (tx) =>
        await tx.query<{ business: string | null; token: string | null }>(
          'select business_id as business, token_id as token from public.password_reset_token_find($1)',
          ['0'.repeat(64)],
        ),
    );
    // The driver's rows are not plain objects, so their fields are compared.
    expect(rows).toEqual([{ business: null, token: null }]);
  });

  it('answers the enrolment lookup through the application, as an invitation accept asks it', async () => {
    const rows = await db.app.withBusiness(
      NO_BUSINESS,
      async (tx) =>
        await tx.query<{
          business: string | null;
          invitation: string | null;
          token: string | null;
        }>(
          `select business_id as business, invitation_id as invitation, token_id as token
             from public.enrolment_token_find($1)`,
          ['0'.repeat(64)],
        ),
    );
    // The driver's rows are not plain objects, so their fields are compared.
    expect(rows).toEqual([{ business: null, invitation: null, token: null }]);
  });

  it("answers the factor reset's live-elsewhere check through the application", async () => {
    const business = await insertBusiness(db.app, `hosted-${randomUUID().slice(0, 8)}`);
    const live = await db.app.withBusiness(
      business,
      async (tx) => await factorLoginLiveElsewhere(tx, randomUUID()),
    );
    // An id that is not a login here answers yes: the check ran and refused on doubt.
    expect(live).toBe(true);
  });

  // Sol S2661-1: where the API roles do not exist (plain Postgres, the self-hosted
  // server) the revoke does nothing and its check passes. They exist here, so the
  // migration runs again with each named as a role that exists nowhere.
  it('runs the revoke clean naming only API roles that do not exist', async () => {
    const absent = `absent_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const text = REVOKE.replaceAll(
      /\b(anon|authenticated|service_role)\b/gu,
      (role) => `${absent}_${role}`,
    );
    expect(text).not.toMatch(/\b(anon|authenticated|service_role)\b/u);
    await expect(db.admin.execute(text)).resolves.toBeDefined();
  });

  // The closing check reads each definer's access list, so a right the revokes by
  // name do not reach still stops the migration: each is planted, then rolled back.
  it.each([
    [
      'a definer the revokes do not name, granted to anon',
      `create function public.planted_definer() returns int language sql security definer as $$ select 1 $$;
       revoke all on function public.planted_definer() from public;
       grant execute on function public.planted_definer() to anon`,
    ],
    [
      'a named definer granted to public',
      'grant execute on function public.map_summary_refresh(uuid) to public',
    ],
    [
      'a named definer granted to a role service_role inherits',
      `create role planted_definer_runner nologin;
       grant execute on function public.map_summary_refresh(uuid) to planted_definer_runner;
       grant planted_definer_runner to service_role`,
    ],
  ])('fails the revoke where an API role may still run %s', async (_, plant) => {
    await expect(
      db.admin.transaction(async (execute) => {
        await execute(plant);
        await execute(REVOKE);
      }),
    ).rejects.toThrow(/an API role may still run a public security definer/u);
  });

  it("answers the broker's fair share count as the broker's role", async () => {
    const [row] = await db.admin.transaction(async (execute) => {
      await execute('set local role ops_astro_broker');
      return await execute<{ room: number }>(
        `select public.model_route_room('m5_ollama', 1) as room`,
      );
    });
    expect(typeof row?.room).toBe('number');
  });
});
