// SPDX-License-Identifier: AGPL-3.0-only
//
// The client record (C32, CS-2.15; migration 0055). A client is an
// organisation the business works for: the party a party-scoped grant names
// and a task's `client` link points at. It is written once by `client.create`
// and never deleted; `client.archive` sets it aside and `client.unarchive`
// brings it back (#2209). An archived client is left out of `client.list`,
// marked archived on the Access read so its pickers skip it while its grants
// and privacy rows still name it, and no task is linked to it; every task and
// grant naming it keeps reading it.
//
// Who may see which client is the grants' answer, asked inside the query: a
// caller with any live grant over the whole business sees every client, and a
// caller whose grants reach only some clients sees those and no count or
// trace of the rest.

import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { EFFECTIVE, type Subject } from '../authority/grants.ts';
import { readableTaskCondition, readableTaskParams } from '../authority/readable-scope.ts';
import { slotOf, TASK_SPINE } from '../tasks/spine.ts';

const CLIENT = slotOf(TASK_SPINE, 'client');
const STATE = slotOf(TASK_SPINE, 'state');

/** Returned, never thrown: the value, or the register's one refusal. */
export type AccessDecision<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly refusal: CommandRefusal };

export interface ClientRow {
  readonly clientId: string;
  readonly name: string;
}

/** A client on the Access read: archived ones marked, so they are named but never offered. */
export interface ClientRecordRow extends ClientRow {
  readonly archived?: true;
}

/** The longest name the table holds (`clients_name_present`). */
export const CLIENT_NAME_MOST = 200;

/**
 * Make a client of this business. The name is checked by the caller; one
 * already taken in any letter case is refused by name, and the insert waits
 * on nothing: the unique index is the one judge of a race between two.
 */
export async function createClient(
  tx: TenantQuery,
  name: string,
  actorId: string,
): Promise<AccessDecision<string>> {
  const rows = await tx.query<{ readonly id: string }>(
    `insert into public.clients (business_id, id, name, created_by_actor_id)
     values ($1, gen_random_uuid(), $2, $3)
     on conflict (business_id, lower(name)) do nothing
     returning id`,
    [tx.businessId, name, actorId],
  );
  const made = rows[0];
  if (made === undefined) {
    return {
      ok: false,
      refusal: refuseCommand(
        'CLIENT_NAME_TAKEN',
        ['name'],
        [
          'This business already has a client of that name.',
          'Read client.list, or choose another name.',
        ],
      ),
    };
  }
  return { ok: true, value: made.id };
}

/** Every client of this business, archived ones marked, for a holder of `access:manage`. */
export async function listAllClients(tx: TenantQuery): Promise<readonly ClientRecordRow[]> {
  const rows = await tx.query<ClientRow & { readonly archived: boolean }>(
    `select id as "clientId", name, archived_at is not null as archived from public.clients
      where business_id = $1 order by lower(name), id`,
    [tx.businessId],
  );
  return rows.map(({ clientId, name, archived }) =>
    archived ? { clientId, name, archived: true } : { clientId, name },
  );
}

/**
 * The clients these subjects' live grants reach, or null when they hold no
 * live grant at all (an answer the read refuses, since empty and denied are
 * different answers). The grant rows are walked by `EFFECTIVE`, the grant
 * check's own expression, so a revoked or expired grant, or one cut from a
 * revoked parent, reaches nothing. `among`, when given, asks only of those
 * clients, so the read follows the caller's list and not the business's size.
 * `liveOnly` leaves archived clients out, for a list to pick from; a task's
 * own client is read whether archived or not.
 */
export async function clientsReached(
  tx: TenantQuery,
  subjects: readonly Subject[],
  among: readonly string[] | null = null,
  liveOnly = false,
): Promise<readonly ClientRow[] | null> {
  const rows = await tx.query<{
    readonly held: boolean;
    readonly client_id: string | null;
    readonly name: string | null;
  }>(
    `${REACH}
     select exists (select 1 from mine) as held, c.id as client_id, c.name
       from (select 1) as one ${REACHED_CLIENTS}
      order by lower(c.name), c.id`,
    reachParams(tx, subjects, among, liveOnly),
  );
  if (rows[0]?.held !== true) return null;
  return rows.flatMap((row) =>
    row.client_id === null || row.name === null
      ? []
      : [{ clientId: row.client_id, name: row.name }],
  );
}

/** A live client in the book, with the two facts the team reads beside its name. */
export interface ClientBookRow extends ClientRow {
  /** The industry its record holds, or null where none is set. */
  readonly industry: string | null;
  /** Its open tasks these subjects may read now: live, neither completed nor cancelled. */
  readonly open: number;
}

/**
 * The live clients these subjects' grants reach, as `clientsReached` lists
 * them, each with its industry and its open tasks, or null when they hold no
 * live grant at all. One statement judges the client reach and each task's
 * read reach (`readableTaskCondition`), so a grant that lapses mid-read
 * reaches nothing in it, and a task the reader may not open is never counted.
 * A grant at a client reaches its record, not its tasks.
 */
export async function clientBook(
  tx: TenantQuery,
  subjects: readonly Subject[],
): Promise<readonly ClientBookRow[] | null> {
  const rows = await tx.query<{
    readonly held: boolean;
    readonly client_id: string | null;
    readonly name: string | null;
    readonly industry: string | null;
    readonly open: string | null;
  }>(
    `${REACH}
     select exists (select 1 from mine) as held, c.id as client_id, c.name,
            (select nullif(btrim(rec.data ->> 'industry'), '') from public.records rec
               join public.record_types rt
                 on rt.business_id = rec.business_id and rt.id = rec.record_type_id
              where rec.business_id = c.business_id and rec.id = c.id and rt.key = 'client'
                and rec.deleted_at is null) as industry,
            (select count(*) from public.records r
               join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
               left join public.records s on s.business_id = r.business_id and s.id = r.${STATE}
              where r.business_id = c.business_id and t.key = 'task' and r.${CLIENT} = c.id
                and r.deleted_at is null
                and coalesce(s.data ->> 'machine_category', '') not in ('completed', 'cancelled')
                and ${readableTaskCondition('r', 6)})::text as open
       from (select 1) as one ${REACHED_CLIENTS}
      order by lower(c.name), c.id`,
    [...reachParams(tx, subjects, null, true), ...readableTaskParams(subjects)],
  );
  if (rows[0]?.held !== true) return null;
  return rows.flatMap((row) =>
    row.client_id === null || row.name === null
      ? []
      : [
          {
            clientId: row.client_id,
            name: row.name,
            industry: row.industry,
            open: Number(row.open ?? 0),
          },
        ],
  );
}

/**
 * The subjects' live grants in this business (`mine`), from `EFFECTIVE`, the
 * grant check's own expression: `$1` the business, `$2` and `$3` the subjects.
 */
const REACH = `${EFFECTIVE},
     mine as (
       select e.scope_kind, e.scope_id from effective e
        where e.business_id = $1
          and exists (select 1 from unnest($2::text[], $3::uuid[]) as s (kind, id)
                       where s.kind = e.subject_kind and s.id = e.subject_id)
     )`;

/**
 * The clients `mine` reaches, as `c`: every client for a grant over the whole
 * business, a client for a grant at it. `$4` asks only of those ids when not
 * null, and `$5` leaves archived clients out.
 */
const REACHED_CLIENTS = `left join public.clients c
         on c.business_id = $1
        and ($4::uuid[] is null or c.id = any($4::uuid[]))
        and (not $5::boolean or c.archived_at is null)
        and exists (select 1 from mine m
                     where m.scope_kind = 'business'
                        or (m.scope_kind = 'party' and m.scope_id = c.id))`;

/**
 * `REACH` and `REACHED_CLIENTS`'s five parameters. An agent credential's
 * subject is held within named keys, and no key names a client list, so it
 * reaches none.
 */
function reachParams(
  tx: TenantQuery,
  subjects: readonly Subject[],
  among: readonly string[] | null,
  liveOnly: boolean,
): unknown[] {
  const asked = subjects.filter((subject) => subject.within === undefined);
  return [
    tx.businessId,
    asked.map((subject) => subject.kind),
    asked.map((subject) => subject.id),
    among,
    liveOnly,
  ];
}

/**
 * #2703: whether these subjects' live grants can reach a client, by the rule
 * `clientsReached` lists them with: a grant over the whole business reaches
 * every client (none made yet included), a grant at a client reaches it while
 * it is live, and a grant at anything else (a task alone) reaches none. Null
 * when they hold no live grant at all.
 */
export async function reachesClients(
  tx: TenantQuery,
  subjects: readonly Subject[],
): Promise<boolean | null> {
  const asked = subjects.filter((subject) => subject.within === undefined);
  const rows = await tx.query<{ readonly held: boolean; readonly reaches: boolean }>(
    `${EFFECTIVE},
     mine as (
       select e.scope_kind, e.scope_id from effective e
        where e.business_id = $1
          and exists (select 1 from unnest($2::text[], $3::uuid[]) as s (kind, id)
                       where s.kind = e.subject_kind and s.id = e.subject_id)
     )
     select exists (select 1 from mine) as held,
            exists (select 1 from mine m
                     where m.scope_kind = 'business'
                        or (m.scope_kind = 'party'
                            and exists (select 1 from public.clients c
                                         where c.business_id = $1 and c.id = m.scope_id
                                           and c.archived_at is null))) as reaches`,
    [tx.businessId, asked.map((subject) => subject.kind), asked.map((subject) => subject.id)],
  );
  const [row] = rows;
  return row?.held === true ? row.reaches : null;
}

/** Whether an id names a client of this business; another business's is not one. */
export async function isClientHere(tx: TenantQuery, clientId: string): Promise<boolean> {
  const rows = await tx.query<{ readonly id: string }>(
    'select id from public.clients where business_id = $1 and id = $2::uuid',
    [tx.businessId, clientId],
  );
  return rows.length === 1;
}

/**
 * Whether a task may be linked to this client now: a client of this business
 * that is not archived. The row is read `for share`, so an archive waiting on
 * it counts the link this transaction makes, and a link waiting on an archive
 * sees it archived.
 */
export async function isClientLive(tx: TenantQuery, clientId: string): Promise<boolean> {
  const rows = await tx.query<{ readonly id: string }>(
    `select id from public.clients
      where business_id = $1 and id = $2::uuid and archived_at is null for share`,
    [tx.businessId, clientId],
  );
  return rows.length === 1;
}

const notFound = (): CommandRefusal =>
  refuseCommand('NOT_FOUND', ['clientId'], ['No client of this business carries that identifier.']);

/** The client's open tasks: live, in a state neither completed nor cancelled. */
async function openTasksOf(tx: TenantQuery, clientId: string): Promise<number> {
  const open = await tx.query<{ readonly n: string }>(
    `select count(*)::text as n from public.records r
       join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
       left join public.records s on s.business_id = r.business_id and s.id = r.${STATE}
      where r.business_id = $1 and t.key = 'task' and r.${CLIENT} = $2::uuid
        and r.deleted_at is null
        and coalesce(s.data ->> 'machine_category', '') not in ('completed', 'cancelled')`,
    [tx.businessId, clientId],
  );
  return Number(open[0]?.n ?? 0);
}

/**
 * Archive a client of this business, refused while a task is open for it:
 * live, and in a state neither completed nor cancelled. The client's row is
 * locked first, so a task linked to it after the count waits and then sees it
 * archived (`isClientLive`).
 */
export async function archiveClient(
  tx: TenantQuery,
  clientId: string,
  actorId: string,
): Promise<AccessDecision<string>> {
  const rows = await tx.query<{ readonly archived: boolean }>(
    `select archived_at is not null as archived from public.clients
      where business_id = $1 and id = $2::uuid for update`,
    [tx.businessId, clientId],
  );
  const row = rows[0];
  if (row === undefined) return { ok: false, refusal: notFound() };
  if (row.archived) {
    return {
      ok: false,
      refusal: refuseCommand(
        'CLIENT_ALREADY_ARCHIVED',
        ['clientId'],
        ['This client is archived already.', 'Send client.unarchive to bring it back.'],
      ),
    };
  }
  const count = await openTasksOf(tx, clientId);
  if (count > 0) {
    return {
      ok: false,
      refusal: refuseCommand(
        'CLIENT_HAS_OPEN_TASKS',
        ['clientId'],
        [
          `This client has ${String(count)} open ${count === 1 ? 'task' : 'tasks'}.`,
          'Complete, cancel or trash them, or link them to another client, first.',
        ],
      ),
    };
  }
  await tx.query(
    `update public.clients set archived_at = now(), archived_by_actor_id = $3
      where business_id = $1 and id = $2::uuid`,
    [tx.businessId, clientId, actorId],
  );
  return { ok: true, value: clientId };
}

/** Bring an archived client of this business back to its lists. */
export async function unarchiveClient(
  tx: TenantQuery,
  clientId: string,
): Promise<AccessDecision<string>> {
  const rows = await tx.query<{ readonly archived: boolean }>(
    `select archived_at is not null as archived from public.clients
      where business_id = $1 and id = $2::uuid for update`,
    [tx.businessId, clientId],
  );
  const row = rows[0];
  if (row === undefined) return { ok: false, refusal: notFound() };
  if (!row.archived) {
    return {
      ok: false,
      refusal: refuseCommand(
        'CLIENT_NOT_ARCHIVED',
        ['clientId'],
        ['This client is not archived.', 'Read client.list for the clients this business has.'],
      ),
    };
  }
  await tx.query(
    `update public.clients set archived_at = null, archived_by_actor_id = null
      where business_id = $1 and id = $2::uuid`,
    [tx.businessId, clientId],
  );
  return { ok: true, value: clientId };
}
