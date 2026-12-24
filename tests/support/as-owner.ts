// SPDX-License-Identifier: AGPL-3.0-only
//
// A fixture's statement, run as the database's owner inside the application
// role's own open transaction (#3698). The application role cannot write an
// authority record itself, so a world that needs one plants it here: beside
// rows of the same transaction that no other connection can see yet.
//
// The way through is a definer function in a schema of its own, put into a
// throwaway database the first time a fixture asks. No migration makes it, so
// no installation has it.

import {
  connectAsAdmin,
  type TenantQuery,
} from '../../packages/core-records/src/tenancy/database.ts';
import type { Decision, ProposedGrant } from '../../packages/core-records/src/authority/grants.ts';
import { APPLICATION_ROLE } from './migrated-template.ts';
import { databaseUrlFromEnvironment, OWNER_URLS } from './owner-urls.ts';

const INSTALL = [
  'create schema if not exists test_fixture',
  `create or replace function test_fixture.run(statement text) returns setof jsonb
     language plpgsql security definer set search_path = public, pg_temp as $run$
   begin
     if statement ~* '\\mreturning\\M' or statement ~* '^\\s*select\\M' then
       return query execute format('with ran as (%s) select to_jsonb(ran) from ran', statement);
     else
       execute statement;
     end if;
   end $run$`,
  'revoke all on function test_fixture.run(text) from public',
  `grant usage on schema test_fixture to ${APPLICATION_ROLE}`,
  `grant execute on function test_fixture.run(text) to ${APPLICATION_ROLE}`,
];

const installed = new Map<string, Promise<void>>();

/** The harness says where it made the database; one it did not make is on the settings' server. */
function ownerUrl(database: string): string {
  const known = OWNER_URLS.get(database);
  if (known !== undefined) return known;
  const server = databaseUrlFromEnvironment();
  if (server === undefined) throw new Error('asOwner: no DATABASE_ADMIN_URL');
  const url = new URL(server);
  url.pathname = `/${database}`;
  return url.toString();
}

async function install(database: string): Promise<void> {
  const owner = connectAsAdmin(ownerUrl(database), { source: 'harness' });
  try {
    await owner.transaction(async (execute) => {
      // Two workers may ask for one shared database at once.
      await execute(`select pg_advisory_xact_lock(hashtextextended('test_fixture', 0))`);
      for (const statement of INSTALL) {
        // oxlint-disable-next-line no-await-in-loop -- in order
        await execute(statement);
      }
    });
  } finally {
    await owner.close();
  }
}

/** A parameter as an untyped literal, which Postgres types from where it stands. */
function literal(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (value instanceof Date) return `'${value.toISOString()}'`;
  if (Array.isArray(value)) {
    const items = value.map((item) =>
      item === null ? 'null' : `"${String(item).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`,
    );
    return literal(`{${items.join(',')}}`);
  }
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return `'${text.replaceAll("'", "''")}'`;
}

/** `text` as the owner, in the transaction `tx` is in. Rows come back as JSON holds them. */
export async function asOwner<Row = Record<string, unknown>>(
  tx: Pick<TenantQuery, 'query'>,
  text: string,
  parameters: readonly unknown[] = [],
): Promise<readonly Row[]> {
  const [at] = await tx.query<{ readonly name: string }>('select current_database() as name');
  if (at === undefined) throw new Error('asOwner: no database');
  let ready = installed.get(at.name);
  if (ready === undefined) {
    ready = install(at.name);
    installed.set(at.name, ready);
  }
  await ready;
  const statement = text.replaceAll(/\$(\d+)/gu, (_, n: string) => {
    if (Number(n) > parameters.length) throw new Error(`asOwner: no parameter $${n}`);
    return literal(parameters[Number(n) - 1]);
  });
  const rows = await tx.query<{ readonly row: Row }>('select test_fixture.run($1) as row', [
    statement,
  ]);
  return rows.map(({ row }) => row);
}

/**
 * A root grant as an installation's owner plants it, judged by nobody: what a
 * world starts from. A grant somebody gives goes through `issueGrant`.
 */
export async function seedGrant(
  tx: TenantQuery,
  proposed: ProposedGrant,
): Promise<Decision<string>> {
  const [made] = await asOwner<{ readonly id: string }>(
    tx,
    `insert into public.grants
       (business_id, id, subject_kind, subject_id, scope_kind, scope_id, collection, action,
        can_delegate, may_permit_delegation, parent_grant_id, granted_by_actor_id, expires_at)
     values ($1, gen_random_uuid(), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     returning id`,
    [
      tx.businessId,
      proposed.subject.kind,
      proposed.subject.id,
      proposed.scope.kind,
      proposed.scope.id,
      proposed.collection,
      proposed.action,
      proposed.canDelegate ?? false,
      proposed.mayPermitDelegation ?? false,
      proposed.parentGrantId,
      proposed.grantedByActorId,
      proposed.expiresAt ?? null,
    ],
  );
  if (made === undefined) throw new Error('seedGrant: the insert returned no row');
  return { ok: true, value: made.id };
}

/** An acting identity the owner plants under a chosen id: a person's own, or an agent for none. */
export async function seedActor(
  tx: TenantQuery,
  id: string,
  personId: string | null = null,
): Promise<void> {
  await asOwner(
    tx,
    'insert into public.actors (business_id, id, kind, person_id) values ($1, $2, $3, $4)',
    [tx.businessId, id, personId === null ? 'agent' : 'person', personId],
  );
}
