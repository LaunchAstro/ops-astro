// SPDX-License-Identifier: AGPL-3.0-only
//
// #1999 PR 1 (#2717), proofs 6, 7 and 18: the two narrow definer functions
// behind sign-in and the link-time check (20261208230000), who may call them,
// what their owner holds, and the operator's duplicate-login check. Read from
// the migrated catalogue of a throwaway database. Red on main: neither
// function, role nor check exists.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWorld, serverUrl, type World } from '../acceptance/world.ts';
import { insertActor, insertLogin, insertMapping, insertPerson } from '../identity/fixture.ts';
import { classify } from './restricted-calls-cases.ts';

const OWNER = 'ops_astro_sign_in_owner';
const CALLER = 'ops_astro_sign_in';
const SIGN_IN = 'ops.sign_in_businesses(text,text)';
const LINK = 'public.login_address_held_elsewhere(text)';
const DUPLICATES = readFileSync(
  new URL('../../scripts/ops/duplicate-logins.sql', import.meta.url),
  'utf8',
);

let world: World;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  world = await createWorld('signdef');
}, 60_000);
afterAll(async () => {
  await world?.close();
});

/** Every role on the cluster but the superusers, the built-ins, the owner, `allowed` and its members. */
async function rolesBut(allowed: string): Promise<readonly string[]> {
  const rows = await world.db.admin.execute<{ readonly rolname: string }>(
    `select rolname from pg_roles
      where rolname !~ '^pg_' and not rolsuper and rolname <> all($1::text[])
        and not pg_has_role(rolname, $2, 'usage') order by 1`,
    [[allowed, OWNER], allowed],
  );
  return rows.map((row) => row.rolname);
}

async function callAs(
  role: string | undefined,
  text: string,
  parameters: unknown[],
): Promise<string> {
  try {
    await world.db.admin.transaction(async (execute) => {
      if (role !== undefined) await execute(`set local role ${role}`);
      await execute(text, parameters);
    });
    return 'ran';
  } catch (error) {
    return classify(error).kind;
  }
}

describe.skipIf(serverUrl === undefined)('the sign-in definers', () => {
  it('6. every role but the sign-in role is denied the sign-in function, and every role but the application role the link-time function', async () => {
    // PUBLIC: a role holding nothing at all.
    const stranger = `stranger_${randomUUID().slice(0, 8)}`;
    await world.db.admin.execute(`create role ${stranger} nologin`);
    try {
      for (const role of await rolesBut(CALLER)) {
        // oxlint-disable-next-line no-await-in-loop -- one role after another
        const outcome = await callAs(
          role,
          `select * from ops.sign_in_businesses('supabase', 'x')`,
          [],
        );
        expect(outcome, role).toBe('denied');
      }
      expect(
        await callAs(CALLER, `select * from ops.sign_in_businesses('supabase', 'x')`, []),
      ).toBe('ran');
      for (const role of await rolesBut('ops_astro_app')) {
        // oxlint-disable-next-line no-await-in-loop -- one role after another
        const outcome = await callAs(
          role,
          `select public.login_address_held_elsewhere('someone@example.test')`,
          [],
        );
        expect(outcome, role).toBe('denied');
      }
    } finally {
      await world.db.admin.execute(`drop role ${stranger}`);
    }
    // As the application inside a business, the one boolean.
    const held = await world.db.app.withBusiness(
      world.alpha,
      async (tx) =>
        await tx.query<{ readonly held: boolean }>(
          `select public.login_address_held_elsewhere('nobody@example.test') as held`,
        ),
    );
    expect(held).toEqual([{ held: false }]);
  });
});

describe.skipIf(serverUrl === undefined)('the sign-in definers', () => {
  it('7. the catalogue is exact: owner, definer, settings, access lists, the owner’s column grants and the caller’s three privileges', async () => {
    expect(await definerCatalogue()).toEqual(EXPECTED_DEFINERS);
    expect(await ownColumnGrants()).toEqual(EXPECTED_COLUMNS);

    // Nothing else, table-wide, for either; and neither is a member of anything nor has members.
    expect(await roleShape()).toEqual({
      table_grants: 0,
      memberships: 0,
      owner_members: 0,
      owner_shape: true,
      caller_shape: true,
      owner_writes: false,
      app_sets: false,
    });

    // A temporary table named like the login table redirects neither function.
    expect(await foundThroughATemporaryLogins()).toEqual([]);
  });

  it('18. the duplicate-login check lists a planted two-business subject and address with their keys, and nothing before', async () => {
    expect(await world.db.admin.execute(DUPLICATES)).toEqual([]);
    const subject = `dup-${randomUUID()}`;
    const address = `dup-${randomUUID().slice(0, 8)}@example.test`;
    for (const businessId of [world.alpha, world.bravo]) {
      // oxlint-disable-next-line no-await-in-loop
      await world.db.app.withBusiness(businessId, async (tx) => {
        const personId = await insertPerson(tx, 'dup');
        const actorId = await insertActor(tx, personId);
        await insertMapping(tx, await insertLogin(tx, subject), personId, actorId);
        await tx.query(
          `insert into public.person_identifiers
             (business_id, id, person_id, kind, value, observed_value, source_system, review_state)
           values ($1, $2, $3, 'email', $4, $4, 'test', 'confirmed')`,
          [tx.businessId, randomUUID(), personId, address],
        );
      });
    }
    const listed = await world.db.admin.execute<{
      readonly kind: string;
      readonly held: string;
      readonly keys: readonly string[];
    }>(DUPLICATES);
    expect(listed).toEqual([
      { kind: 'address', held: address, keys: ['alpha', 'bravo'] },
      { kind: 'subject', held: subject, keys: ['alpha', 'bravo'] },
    ]);
  });
});

const CONFIG = ['search_path=pg_catalog, pg_temp', 'row_security=off'];

/** Proof 7: the two definers as the catalogue must hold them. */
const EXPECTED_DEFINERS = [
  {
    signature: 'login_address_held_elsewhere(text)',
    owner: OWNER,
    definer: true,
    config: CONFIG,
    acl: [`${OWNER}:EXECUTE`, 'ops_astro_app:EXECUTE'],
  },
  {
    signature: 'ops.sign_in_businesses(text,text)',
    owner: OWNER,
    definer: true,
    config: CONFIG,
    acl: [`${OWNER}:EXECUTE`, `${CALLER}:EXECUTE`],
  },
];

/** Proof 7: the owner's column reads and the caller's one column, and nothing else. */
const EXPECTED_COLUMNS = [
  ...['business_id', 'provider', 'subject'].map((c) => `${OWNER} SELECT public.logins.${c}`),
  ...['address', 'business_id', 'expires_at', 'state'].map(
    (c) => `${OWNER} SELECT public.invitations.${c}`,
  ),
  ...['business_id', 'kind', 'person_id', 'review_state', 'value'].map(
    (c) => `${OWNER} SELECT public.person_identifiers.${c}`,
  ),
  ...['active', 'business_id', 'person_id'].map((c) => `${OWNER} SELECT public.person_logins.${c}`),
  `${CALLER} INSERT ops.ended_provider_sessions.session_id`,
  `${CALLER} SELECT ops.ended_provider_sessions.session_id`,
].toSorted();

/** The two definers as the catalogue holds them. */
async function definerCatalogue(): Promise<unknown> {
  const functions = await world.db.admin.execute<{
    readonly signature: string;
    readonly owner: string;
    readonly definer: boolean;
    readonly config: readonly string[];
    readonly acl: readonly string[];
  }>(
    `select p.oid::regprocedure::text as signature, pg_get_userbyid(p.proowner) as owner,
            p.prosecdef as definer, coalesce(p.proconfig, '{}') as config,
            (select array_agg(pg_get_userbyid(a.grantee) || ':' || a.privilege_type order by 1)
               from aclexplode(p.proacl) a) as acl
       from pg_proc p where p.oid in ($1::regprocedure, $2::regprocedure) order by 1`,
    [SIGN_IN, LINK],
  );
  return functions;
}

/** Every column grant held by the owner or the caller, one line each. */
async function ownColumnGrants(): Promise<readonly string[]> {
  const columns = await world.db.admin.execute<{ readonly line: string }>(
    `select pg_get_userbyid(acl.grantee) || ' ' || acl.privilege_type || ' ' ||
            n.nspname || '.' || c.relname || '.' || a.attname as line
       from pg_attribute a join pg_class c on c.oid = a.attrelid
       join pg_namespace n on n.oid = c.relnamespace
       cross join lateral aclexplode(a.attacl) acl
      where a.attacl is not null and pg_get_userbyid(acl.grantee) in ($1, $2) order by 1`,
    [OWNER, CALLER],
  );
  return columns.map((row) => row.line);
}

/** The two roles' shape: table grants, memberships, members, flags, writes and sets. */
async function roleShape(): Promise<unknown> {
  const [shape] = await world.db.admin.execute<Record<string, unknown>>(
    `select
       (select count(*)::int from information_schema.role_table_grants
         where grantee in ($1, $2)) as table_grants,
       (select count(*)::int from pg_auth_members m
         where m.member in ($1::regrole, $2::regrole)) as memberships,
       (select count(*)::int from pg_auth_members m
         where m.roleid = $1::regrole and (m.set_option or m.inherit_option)) as owner_members,
       (select rolbypassrls and not rolcanlogin from pg_roles where rolname = $1) as owner_shape,
       (select not rolbypassrls and not rolcanlogin from pg_roles where rolname = $2) as caller_shape,
       has_table_privilege($1, 'public.logins', 'insert') or has_table_privilege($1, 'public.logins', 'update')
         or has_table_privilege($1, 'public.logins', 'delete') as owner_writes,
       pg_has_role('ops_astro_app', $1, 'SET') or pg_has_role('ops_astro_app', $2, 'SET')
         or pg_has_role($3, $1, 'SET') or pg_has_role($3, $2, 'SET') as app_sets`,
    [OWNER, CALLER, world.db.loginRole],
  );
  return shape;
}

/** The sign-in function's answer with a temporary `logins` table naming a subject. */
async function foundThroughATemporaryLogins(): Promise<unknown> {
  const subject = `temp-only-${randomUUID()}`;
  const found = await world.db.admin.transaction(async (execute) => {
    await execute(
      'create temporary table logins (business_id uuid, provider text, subject text) on commit drop',
    );
    await execute(`insert into pg_temp.logins values ($1, 'supabase', $2)`, [world.alpha, subject]);
    await execute(`set local role ${CALLER}`);
    return await execute<{ readonly id: string }>(
      'select id from unnest(ops.sign_in_businesses($1, $2)) as id',
      ['supabase', subject],
    );
  });
  return found;
}
