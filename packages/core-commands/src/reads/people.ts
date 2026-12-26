// SPDX-License-Identifier: AGPL-3.0-only
//
// The people a task may be assigned to.
//
// "Active membership" is the whole of it, and it is the same condition
// `resolveLogin` uses to decide whether a caller may act at all. That is
// deliberate: the assignee choices a screen offers and the people the server
// will accept an assignment to have to be one list, or the screen offers a
// choice the server then refuses.
//
// Nothing here crosses a business. The query is scoped by the business the
// session set and row security holds the same line underneath it, so a person
// of another business is not filtered out -- they are not visible to filter.

import {
  asksMoneyStepUp,
  checkDelegatedAuthority,
  DELEGATION_STANDS,
  heldPermissions,
  listAllClients,
  listClientPrivacy,
  resolveLiveById,
  standsOnShares,
} from '../../../core-records/src/index.ts';
import type { Action, HeldPermission, TenantQuery } from '../../../core-records/src/index.ts';
import { declarationOf, EXTERNAL_WRITES } from '../../../core-wire/src/index.ts';
import type {
  AccessAgent,
  AccessPermission,
  AccessPerson,
  AccessPreview,
  AccessReadResult,
  TeamMemberView,
} from '../../../core-wire/src/index.ts';
import type { PersonView } from './requests.ts';
import { isInternalReader } from './tasks.ts';

export async function listPeople(tx: TenantQuery): Promise<readonly PersonView[]> {
  const rows = await tx.query<{ readonly id: string; readonly display_name: string }>(
    `select p.id, p.display_name
       from public.people p
       join public.memberships m
         on m.business_id = p.business_id and m.person_id = p.id and m.active
      where p.business_id = $1
      order by p.display_name`,
    [tx.businessId],
  );
  return rows.map((row) => ({ personId: row.id, name: row.display_name }));
}

/**
 * The caller's own name, for the person menu (C23). By the session's own
 * person, in the session's own business: there is no other row it could read.
 */
export async function readOwnName(tx: TenantQuery, personId: string): Promise<string> {
  const rows = await tx.query<{ readonly display_name: string }>(
    `select display_name from public.people where business_id = $1 and id = $2`,
    [tx.businessId, personId],
  );
  const name = rows[0]?.display_name;
  if (name === undefined) throw new Error('readOwnName: the resolved session has no person row');
  return name;
}

/**
 * The Team panel's people strip (MP-7-10): the business's staff, each with
 * their availability, or none when they never set it (available). A client of
 * the business is not on it: the list is staff only, as the panel is.
 */
export async function listTeam(tx: TenantQuery): Promise<readonly TeamMemberView[]> {
  const rows = await tx.query<{
    readonly id: string;
    readonly display_name: string;
    readonly role_key: string;
    readonly state: 'available' | 'away' | null;
    readonly reason: string | null;
  }>(
    `select p.id, p.display_name, m.role_key, a.state, a.reason
       from public.people p
       join public.memberships m
         on m.business_id = p.business_id and m.person_id = p.id and m.active
       left join public.person_availability a
         on a.business_id = p.business_id and a.person_id = p.id
      where p.business_id = $1
      order by p.display_name, p.id`,
    [tx.businessId],
  );
  return rows
    .filter((row) => isInternalReader(row.role_key))
    .map((row) => ({
      personId: row.id,
      name: row.display_name,
      availability: row.state === null ? null : { state: row.state, reason: row.reason },
    }));
}

interface DelegationRow {
  readonly id: string;
  readonly agent_actor_id: string;
  readonly person_id: string;
  readonly display_name: string;
  readonly purpose: string;
  readonly collections: readonly string[];
  readonly actions: readonly string[];
  readonly purpose_scope_kind: 'record';
  readonly purpose_scope_id: string;
  readonly expires_at: Date;
  readonly held_to_run: boolean;
}

/**
 * The delegations Access lists: live by their own lifetime, their agent
 * active, and a child's parent live too (not handed back, revoked or
 * expired), as `checkDelegatedAuthority` asks at each of the child's calls.
 *
 * `held_to_run` says the server holds it to its run's commands, by the rule
 * `excludedFromTakenLaunch` asks at each call: a launch's own delegation once
 * the launch left `waiting`, and a pickup's child of a launch in any state.
 * Read here without that check's locks: a list never makes a command wait.
 */
async function standingDelegations(tx: TenantQuery): Promise<readonly DelegationRow[]> {
  return await tx.query<DelegationRow>(
    `select d.id, d.agent_actor_id, p.id as person_id, p.display_name, d.purpose, d.collections,
            d.actions, d.purpose_scope_kind, d.purpose_scope_id, d.expires_at,
            exists (select 1 from public.task_launches l
                     where l.business_id = d.business_id
                       and ((l.delegation_id = d.id and l.state <> 'waiting')
                            or l.delegation_id = d.parent_delegation_id)) as held_to_run
       from public.delegations d
       join public.actors a
         on a.business_id = d.business_id and a.id = d.agent_actor_id and a.active
       join public.people p
         on p.business_id = d.business_id and p.id = d.delegate_person_id
      where d.business_id = $1 and ${DELEGATION_STANDS}
      order by d.granted_at, d.id`,
    [tx.businessId],
  );
}

/**
 * Settings ▸ Access (C32): Team, Clients and Agents, each with what it may do
 * now. One list of people underneath all three (RC-22). Team is `listPeople`
 * itself, not a copy of its query. Clients are the people with no active
 * membership who stand on a share, by `standsOnShares`, the rule sign-in
 * asks. A former member whose grant outlived them is on neither list: sign-in
 * refuses them, so they can do nothing now. An agent carries its person's row,
 * listed only while its delegation stands (`standingDelegations`).
 *
 * Each person also carries their live grant rows by id, from the same walk,
 * whether or not sign-in would admit them, a grant left on an inactive acting
 * identity included, so any one can be revoked (`access.revoke`). The walk
 * reads this business's grants alone.
 *
 * Each preview is `heldPermissions`, the grant check's own walk, without
 * dormant grants, for a person sign-in would admit: one with standing, an
 * active login mapping and an active acting identity, as `resolveLogin` asks.
 * The grant check runs only behind sign-in, so a person it refuses (for
 * instance `ACTOR_INACTIVE`) is shown no permission. It cannot say more than
 * the check grants. A client's preview also passes the envelope's
 * no-membership gate (R4, `admitsSelfWrite`): reads, and the writes
 * `EXTERNAL_WRITES` declares. Each previewed permission carries `stepUp`, the
 * command path's own `asksMoneyStepUp`, so a money key is not shown usable on
 * any sign-in.
 */
export async function readAccess(tx: TenantQuery): Promise<Omit<AccessReadResult, 'ok'>> {
  const team = await listPeople(tx);
  const held = await heldPermissions(tx, { dormant: true });
  const members = new Set(team.map((person) => person.personId));
  const outside: string[] = [];
  for (const personId of new Set(held.map((permission) => permission.personId))) {
    // oxlint-disable-next-line no-await-in-loop
    if (!members.has(personId) && (await standsOnShares(tx, personId))) outside.push(personId);
  }
  const acting = await tx.query<{ readonly person_id: string }>(
    `select a.person_id from public.actors a
      where a.business_id = $1 and a.kind = 'person' and a.active
        and exists (select 1 from public.person_logins pl
                     where pl.business_id = a.business_id and pl.person_id = a.person_id
                       and pl.active)`,
    [tx.businessId],
  );
  const admitted = new Set(acting.map((row) => row.person_id));
  const clients = await tx.query<{ readonly id: string; readonly display_name: string }>(
    `select id, display_name from public.people
      where business_id = $1 and id = any($2::uuid[])
      order by display_name, id`,
    [tx.businessId, outside],
  );
  const delegations = await standingDelegations(tx);
  const preview = await previewsOf(
    tx,
    held.filter((permission) => !permission.dormant),
  );
  const withPreview = (person: PersonView, member: boolean): AccessPerson => ({
    ...person,
    permissions: admitted.has(person.personId) ? preview(person.personId, member) : [],
    grants: held
      .filter((permission) => permission.personId === person.personId)
      .map(({ grantId, collection, action, scope }) => ({ grantId, collection, action, scope })),
  });
  return {
    team: team.map((person) => withPreview(person, true)),
    clients: clients.map((row) => withPreview({ personId: row.id, name: row.display_name }, false)),
    agents: await agentsOf(tx, delegations),
    clientRecords: await listAllClients(tx),
    clientPrivacy: await listClientPrivacy(tx),
  };
}

/** The keys a person without a membership may write on: `EXTERNAL_WRITES`' own declarations. */
const EXTERNAL_KEYS = new Set(
  EXTERNAL_WRITES.map((command) => {
    const { collection, action } = declarationOf(command);
    return `${collection}:${action}`;
  }),
);

/**
 * A person's preview: their held permissions once each, every one marked with
 * `asksMoneyStepUp`, the command path's own answer, asked once per key. A
 * client's keeps only the reads and the keys `EXTERNAL_KEYS` names.
 */
async function previewsOf(
  tx: TenantQuery,
  held: readonly HeldPermission[],
): Promise<(personId: string, member: boolean) => AccessPreview[]> {
  const asked = new Map<string, boolean>();
  for (const { collection, action } of held) {
    const key = `${collection}:${action}`;
    // oxlint-disable-next-line no-await-in-loop
    if (!asked.has(key)) asked.set(key, await asksMoneyStepUp(tx, { collection, action }));
  }
  return (personId, member) =>
    once(
      held.filter(
        ({ personId: holder, collection, action }) =>
          holder === personId &&
          (member || action === 'read' || EXTERNAL_KEYS.has(`${collection}:${action}`)),
      ),
    ).map(({ collection, action, scope }) => ({
      collection,
      action,
      scope,
      stepUp: asked.get(`${collection}:${action}`) === true,
    }));
}

/** Each permission once, whether the grant names the person or their acting identity. */
function once(held: readonly AccessPermission[]): AccessPermission[] {
  const kept = new Map<string, AccessPermission>();
  for (const { collection, action, scope } of held) {
    kept.set(`${collection}:${action}:${scope.kind}:${scope.id}`, { collection, action, scope });
  }
  return [...kept.values()];
}

/**
 * What each agent may do: `checkDelegatedAuthority` itself asked, on the
 * delegation's one record, for each collection and action its purpose
 * carries. The check is called, not copied, so whose grants a delegation
 * draws on (its person's, a Launch's minting identity, a helper's parent)
 * and which of them count is the check's rule alone. One held to its run
 * (`held_to_run`) keeps only its task's read. What else it may send is a list
 * of commands, not of keys (`ANSWER_RUN_COMMANDS`, `PICKUP_RUN_COMMANDS`): a
 * pickup's correction to a website is one, though its key is not shown here.
 */
async function agentsOf(tx: TenantQuery, rows: readonly DelegationRow[]): Promise<AccessAgent[]> {
  const agents: AccessAgent[] = [];
  for (const row of rows) {
    const scope = { kind: row.purpose_scope_kind, id: row.purpose_scope_id };
    // oxlint-disable-next-line no-await-in-loop -- one transaction and connection
    const delegation = await resolveLiveById(tx, row.agent_actor_id, row.id);
    const permissions: AccessPermission[] = [];
    for (const collection of row.collections) {
      for (const action of row.actions as readonly Action[]) {
        if (row.held_to_run && !(collection === 'task' && action === 'read')) continue;
        const request = { collection, action, scope };
        // oxlint-disable-next-line no-await-in-loop -- one transaction and connection
        if (delegation && (await checkDelegatedAuthority(tx, delegation, request)).ok) {
          permissions.push(request);
        }
      }
    }
    agents.push({
      agentActorId: row.agent_actor_id,
      delegationId: row.id,
      purpose: row.purpose,
      person: { personId: row.person_id, name: row.display_name },
      expiresAt: row.expires_at.toISOString(),
      heldToRun: row.held_to_run,
      permissions,
    });
  }
  return agents;
}
