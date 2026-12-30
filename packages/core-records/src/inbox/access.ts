// SPDX-License-Identifier: AGPL-3.0-only
//
// An inbox item's access axis (INB-1a), derived on every read from the
// recipient's live grants and never stored: readable, withheld or gone.
// A team conversation's item (C71) is held by its current members who may chat.
import {
  EFFECTIVE,
  effectiveGrants,
  type Action,
  type Scope,
  type Subject,
} from '../authority/grants.ts';
import { INTERNAL_ROLE_KEYS } from '../authority/internal-roles.ts';
import { THREAD_ROOT_READABLE } from '../team/thread-visibility.ts';
import { grantedScopes } from '../authority/grant-reach.ts';
import { isWayfinderRecord, wayfinderFacts } from '../tasks/wayfinder.ts';
import { mapTicketCondition, wayfinderCondition } from '../tasks/wayfinder.ts';
import type { TenantQuery } from '../tenancy/database.ts';

/**
 * The roles shown a task's internal projection (`isInternalReader`). Anyone
 * else, an external party first, is shown the client view, which no map or
 * map ticket reaches (WF-1), so their inbox withholds items about one.
 */
export { INTERNAL_ROLE_KEYS } from '../authority/internal-roles.ts';

/** Whether person $2 of business $1 holds an internal role, as SQL. */
const INTERNAL = `exists (select 1 from public.memberships m
                   where m.business_id = $1 and m.person_id = $2 and m.active
                     and m.role_key in (${INTERNAL_ROLE_KEYS.map((key) => `'${key}'`).join(', ')}))`;

/**
 * Derived at every read, never stored. `withheld`: the recipient holds no read
 * on the task, or reads it only as a client and it is a map or map ticket.
 * `gone`: the task is trashed and the recipient still holds read on it;
 * without read a trashed task is withheld, so it tells a stranger nothing.
 */
export type InboxAccess = 'readable' | 'withheld' | 'gone';

/** Whether record `r` is a team conversation (C71), in a query that names it `r`. */
export const IS_CONVERSATION = `exists (select 1 from public.record_types ct
   where ct.business_id = r.business_id and ct.id = r.record_type_id
     and ct.key = 'team_conversation')`;

/** Whether `person` (SQL) is staff of `r`'s business: shown a task's internal projection. */
export const staff = (person: string): string => `exists (select 1 from public.memberships ms
     where ms.business_id = r.business_id and ms.person_id = ${person} and ms.active
       and ms.role_key in ('owner', 'admin', 'member'))`;

/**
 * Whether `person` (SQL) may chat in `r`'s business now: staff holding a live
 * business-wide `chat:comment`, its expiry read on the statement's clock.
 */
export const chatsNow = (person: string): string => `(${staff(person)}
   and exists (${EFFECTIVE}
     select 1 from effective e
      where e.business_id = r.business_id and e.collection = 'chat' and e.action = 'comment'
        and e.scope_kind = 'business' and ${heldBy(person)}
        and (e.expires_at is null or e.expires_at > clock_timestamp())))`;

/** Whether grant `e` names `person` (an SQL expression) or one of their active acting identities. */
const heldBy = (
  person: string,
): string => `((e.subject_kind = 'person' and e.subject_id = ${person})
   or (e.subject_kind = 'actor' and e.subject_id in (
         select a.id from public.actors a
          where a.business_id = r.business_id and a.person_id = ${person}
            and a.kind = 'person' and a.active)))`;

/** Whether `person` (SQL) is a current member of `r` who may chat, joined by `since` when given. */
export const inConversation = (person: string, since?: string): string =>
  `(exists (select 1 from public.team_conversation_members cm
   where cm.business_id = r.business_id and cm.conversation_id = r.id
     and cm.person_id = ${person} and cm.left_at is null${
       since === undefined ? '' : ` and cm.joined_at <= ${since}`
     }) and ${chatsNow(person)})`;

/** Item `i` is no reply, or `person` is staff now: only staff are told of one (#4056). */
export const replyStaff = (person: string): string => `(i.reason <> 'reply' or ${staff(person)})`;

/** A chat mention's or reply's message and root must remain readable beside its conversation r. */
export const readableChatMessage = (person: string, messageId: string): string => `exists (
  select 1 from public.records c
    join public.record_types ct on ct.business_id = c.business_id and ct.id = c.record_type_id and ct.key = 'task_comment'
    join public.team_conversation_members m on m.business_id = c.business_id and m.conversation_id = c.uuid_4
     and m.person_id = ${person} and m.left_at is null
   where c.business_id = r.business_id and c.uuid_4 = r.id and c.id = ${messageId}
     and c.deleted_at is null and c.ts_1 >= m.joined_at and ${THREAD_ROOT_READABLE})`;

export const chatItemReadable = (person: string): string =>
  `(i.reason not in ('mention', 'reply') or i.fact_kind <> 'record' or ${readableChatMessage(person, 'i.fact_id')})`;

/** Whether `person` reads live record `r` now as `taskAccess` does, in the statement acting on it. */
export const readableNow = (person: string, since: string): string => `(r.deleted_at is null
  and case when ${IS_CONVERSATION} then ${inConversation(person, since)}
   else exists (${EFFECTIVE}
     select 1 from effective e
      where e.business_id = r.business_id and e.collection = 'task' and e.action = 'read'
        and (e.scope_kind = 'business' or (e.scope_kind = 'record' and e.scope_id = r.id)
             or (e.scope_kind = 'party' and e.scope_id = r.uuid_7 and ${staff(person)})
             or (e.scope_kind = 'record' and e.scope_id = r.uuid_4 and ${mapTicketCondition('r')}))
        and ${heldBy(person)}) and (${staff(person)} or not ${wayfinderCondition('r')}) end)`;

/** One person's access to one task or conversation; given `raisedAt`, a member since then. */
export async function taskAccess(
  tx: TenantQuery,
  personId: string,
  taskId: string,
  raisedAt?: string,
  messageId?: string | null,
): Promise<InboxAccess> {
  const rows = await tx.query<{
    readonly trashed: boolean;
    readonly clientId: string | null;
    readonly conversation: boolean;
    readonly member: boolean;
  }>(
    `select r.deleted_at is not null as trashed, r.uuid_7 as "clientId",
            ${IS_CONVERSATION} as conversation,
            ${inConversation('$3::uuid', `coalesce($4::timestamptz, 'infinity')`)} and ($5::uuid is null or ${readableChatMessage('$3::uuid', '$5::uuid')}) as member
       from public.records r where r.business_id = $1 and r.id = $2`,
    [tx.businessId, taskId, personId, raisedAt ?? null, messageId ?? null],
  );
  const task = rows[0];
  if (task === undefined) return 'gone';
  if (task.conversation) return task.member ? (task.trashed ? 'gone' : 'readable') : 'withheld';
  // A business grant, a grant on this task, or a staff party grant on the
  // task's own client: a party grant on another client reaches nothing here,
  // which is the client separation, and an outside person's reaches only the
  // tasks shared with them (`clientTaskRead`, #3032).
  if (
    !(await holdsOnTask(tx, personId, { id: taskId, clientId: task.clientId }, 'read')) &&
    !(await readsThroughMap(tx, personId, taskId))
  ) {
    return 'withheld';
  }
  if ((await isWayfinderRecord(tx, taskId)) && !(await isInternal(tx, personId))) return 'withheld';
  return task.trashed ? 'gone' : 'readable';
}

/**
 * A read grant on the task's map covers it (W12), never a nested map, as
 * `task.read` admits it. The task is then held `for share` and read again, as
 * that read holds it, so no move commits before the caller has used the answer,
 * and a placement is never paired with grants read after it changed.
 */
export async function readsThroughMap(
  tx: TenantQuery,
  personId: string,
  taskId: string,
): Promise<boolean> {
  const map = (await wayfinderFacts(tx, taskId))?.mapId ?? null;
  if (map === null || map === taskId) return false;
  if (!(await holdsOnTask(tx, personId, { id: map, clientId: null }, 'read', 'exact')))
    return false;
  return (await wayfinderFacts(tx, taskId, true))?.mapId === map;
}

async function isInternal(tx: TenantQuery, personId: string): Promise<boolean> {
  const rows = await tx.query<{ readonly internal: boolean }>(`select ${INTERNAL} as internal`, [
    tx.businessId,
    personId,
  ]);
  return rows[0]?.internal === true;
}

/** The person and their own acting identities: the two a grant may name. */
async function recipientSubjects(tx: TenantQuery, personId: string): Promise<readonly Subject[]> {
  const actors = await tx.query<{ readonly id: string }>(
    `select id from public.actors
      where business_id = $1 and person_id = $2 and kind = 'person' and active`,
    [tx.businessId, personId],
  );
  return [
    { kind: 'person', id: personId },
    ...actors.map((actor): Subject => ({ kind: 'actor', id: actor.id })),
  ];
}

/**
 * Whether a person holds `task:<action>` on a task now (INB-1e), through the
 * same walk access takes: an unattended item asks read of every recipient,
 * and decide of a decision's. A party grant reaches the client's tasks for
 * staff only, as `task.read` admits it (`clientTaskRead`).
 */
export async function holdsOnTask(
  tx: TenantQuery,
  personId: string,
  task: { readonly id: string; readonly clientId: string | null },
  action: Action,
  reach: 'task-client' | 'exact' = 'task-client',
): Promise<boolean> {
  const subjects = await recipientSubjects(tx, personId);
  const scopes: Scope[] = [{ kind: 'record', id: task.id }];
  if (reach !== 'exact' && task.clientId !== null && (await isInternal(tx, personId)))
    scopes.push({ kind: 'party', id: task.clientId });
  for (const scope of scopes) {
    // oxlint-disable-next-line no-await-in-loop
    const grants = await effectiveGrants(
      tx,
      subjects,
      { collection: 'task', action, scope },
      reach,
    );
    if (grants.length > 0) return true;
  }
  return false;
}

/**
 * Whether a person holds `task:<action>` across the business now: what an
 * escalated gate asks of its decider (T3a), through the same walk.
 */
export async function holdsAcrossBusiness(
  tx: TenantQuery,
  personId: string,
  action: Action,
): Promise<boolean> {
  const subjects = await recipientSubjects(tx, personId);
  const scope: Scope = { kind: 'business', id: null };
  const grants = await effectiveGrants(tx, subjects, { collection: 'task', action, scope });
  return grants.length > 0;
}

/**
 * Where a person reads tasks now, for a query that filters inside itself
 * (INB-1e): the whole business, these tasks, or these clients' tasks. The
 * same grants `taskAccess` asks, listed once instead of asked per task.
 */
export async function readScopes(
  tx: TenantQuery,
  personId: string,
): Promise<{
  readonly business: boolean;
  readonly records: readonly string[];
  readonly parties: readonly string[];
}> {
  const scopes = await grantedScopes(tx, await recipientSubjects(tx, personId), {
    collection: 'task',
    action: 'read',
  });
  const ids = (kind: Scope['kind']): string[] =>
    scopes.flatMap((scope) => (scope.kind === kind && scope.id !== null ? [scope.id] : []));
  return {
    business: scopes.some((scope) => scope.kind === 'business'),
    records: ids('record'),
    // A party grant reaches the client's tasks for staff only (`clientTaskRead`).
    parties: (await isInternal(tx, personId)) ? ids('party') : [],
  };
}

/**
 * Where person $2 reads tasks now, for a query that filters inside itself
 * (INB-1e): `reach`, one row of the whole business, these tasks, or these
 * clients' tasks (staff only), and whether they read as staff (`internal`). The same grants
 * `taskAccess` asks, walked in the statement that uses them, so a grant
 * revoked before that statement runs reaches nothing in it. Opens a `with`
 * list for the caller's own queries to follow.
 */
export const REACH: string = `${EFFECTIVE},
  reach as (
    select ${INTERNAL} as internal,
           coalesce(bool_or(e.scope_kind = 'business'), false) as business,
           coalesce(array_agg(e.scope_id) filter (where e.scope_kind = 'record'), '{}') as records,
           coalesce(array_agg(e.scope_id) filter (where e.scope_kind = 'party' and ${INTERNAL}), '{}') as parties
      from effective e
     where e.collection = 'task' and e.action = 'read'
       and (e.scope_kind = 'business' or e.scope_id is not null)
       and ((e.subject_kind = 'person' and e.subject_id = $2)
            or (e.subject_kind = 'actor' and e.subject_id in (
                  select a.id from public.actors a
                   where a.business_id = $1 and a.person_id = $2 and a.kind = 'person' and a.active)))
  )`;
