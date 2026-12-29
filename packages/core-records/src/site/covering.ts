// SPDX-License-Identifier: AGPL-3.0-only
//
// C80's grant filter, shared by every covered read and write over
// `live_corrections` (0311): the caller's grant at the correction's own party,
// judged in the query at the instant the statement reads the clock, and the
// share lock that keeps the grants a covered write rests on in place until it
// commits.

import { EFFECTIVE, askedFor, checkAuthority, type Subject } from '../authority/grants.ts';
import type { TenantQuery, TransactionQuery } from '../tenancy/database.ts';

/**
 * The effective grants, and the instant the statement reads the clock:
 * `now()` is the transaction's start, so a grant that expired since then
 * would still cover a later read in the same transaction.
 */
export const EFFECTIVE_AT: string = `${EFFECTIVE}, instant as materialized (select clock_timestamp() as at)`;

/** Covered by a grant still live at the statement's instant: one that ended by then covers nothing. */
export const COVERED: string = `exists (
    select 1 from effective e
     where e.collection = $2 and e.action = $3
       and (e.expires_at is null or e.expires_at > (select i.at from instant i))
       and exists (select 1 from unnest($4::text[], $5::uuid[]) as s (kind, id)
                    where s.kind = e.subject_kind and s.id = e.subject_id)
       and (e.scope_kind = 'business' or (e.scope_kind = 'party' and e.scope_id = c.party_id)))`;

export interface Covering {
  readonly subjects: readonly Subject[];
  readonly collection: string;
  readonly action: string;
}

/**
 * The query's parameters, with only the subjects asked about this key: an
 * agent credential's person counts within the keys it ticked (API-2), so the
 * guarantee lives here and not in each caller.
 */
export const coveringParameters = (covering: Covering): readonly unknown[] => {
  const asked = askedFor(covering.subjects, covering);
  return [
    covering.collection,
    covering.action,
    asked.map((subject) => subject.kind),
    asked.map((subject) => subject.id),
  ];
};

/** Whether a hold waits for a grant being changed, or fails there and then (55P03). */
export type GrantWait = 'wait' | 'nowait';

/**
 * Share-lock, in id order, every grant the covering subjects hold on this key
 * and each grant it descends from, for the rest of the transaction. A
 * revocation that committed first is seen by the caller's next statement; one
 * that comes later waits for the caller's write to commit.
 */
export async function holdCoveringGrants(
  tx: TenantQuery,
  covering: Covering,
  wait: GrantWait = 'wait',
): Promise<readonly string[]> {
  const held = await tx.query<{ readonly id: string }>(
    `with recursive chain as (
       select g.id, g.parent_grant_id from public.grants g
        where g.business_id = $1 and g.collection = $2 and g.action = $3
          and exists (select 1 from unnest($4::text[], $5::uuid[]) as s (kind, id)
                       where s.kind = g.subject_kind and s.id = g.subject_id)
       union
       select p.id, p.parent_grant_id from public.grants p
         join chain c on p.id = c.parent_grant_id
        where p.business_id = $1
     )
     select g.id from public.grants g
      where g.business_id = $1 and g.id in (select id from chain)
      order by g.id
      for share${wait === 'nowait' ? ' nowait' : ''}`,
    [tx.businessId, ...coveringParameters(covering)],
  );
  return held.map((row) => row.id);
}

/**
 * `work`, which locks its task and holds its grants after it, never waiting on a grant while it
 * holds the task (#3822). `access.end` and `grant.revoke` take the grants and then the task, so
 * waiting there could close a ring with them.
 *
 * `work` runs in a savepoint and holds its grants `nowait`. When one is being changed (55P03),
 * the savepoint is rolled back, which lets the task go and undoes what `work` wrote; `hold` waits
 * for the grants with no task held; and `work` runs once more, on grants it already has. That
 * second run is the last. Any other fault leaves as it came, so the command entry still retries a
 * deadlock.
 */
export async function withGrantsAfterTask<T>(
  tx: TenantQuery,
  hold: () => Promise<unknown>,
  work: (tx: TenantQuery, wait: GrantWait) => Promise<T>,
): Promise<T> {
  const held = tx as Partial<TransactionQuery>;
  if (typeof held.savepoint !== 'function') throw new Error('grants after a task need a savepoint');
  const ran: { value?: T; fault?: unknown } = {};
  const done = await held.savepoint(async (inner) => {
    try {
      ran.value = await work(inner, 'nowait');
    } catch (error) {
      ran.fault = error;
      throw error;
    }
  });
  if (done) return ran.value as T;
  const fault = ran.fault ?? new Error('the write failed with no fault named');
  if ((fault as { readonly code?: unknown }).code !== '55P03') throw fault;
  await hold();
  return await work(tx, 'wait');
}

/**
 * Whether a grant live at this statement's own instant covers `partyId` (null:
 * only a business-wide grant counts). A write asks it after its last lock wait,
 * with its grants held, so one revoked or expired during a wait covers nothing.
 */
export async function coveredAt(
  tx: TenantQuery,
  covering: Covering,
  partyId: string | null,
): Promise<boolean> {
  const rows = await tx.query<{ readonly covered: boolean }>(
    `${EFFECTIVE_AT}
     select true as covered from (select $1::uuid as business_id, $6::uuid as party_id) c
      where ${COVERED}`,
    [tx.businessId, ...coveringParameters(covering), partyId],
  );
  return rows.length > 0;
}

/** A person's own lease (no delegation): its holder's identities, their task writes held. */
export interface OwnHeld {
  readonly own: readonly Subject[];
  readonly taskId: string;
  /** The grants its hold locked: only these carry the write, as the delegated branch's. */
  readonly held: readonly string[];
}

/**
 * The holder of a person's own lease, as the subjects a grant may name, with their task writes
 * share-locked where `holdPersonWrites` holds a delegation's (the lock order is the same).
 */
export async function holdOwnWrite(
  tx: TenantQuery,
  actorId: string,
  taskId: string,
): Promise<OwnHeld> {
  const [actor] = await tx.query<{ readonly person_id: string | null }>(
    'select person_id from public.actors where business_id = $1 and id = $2',
    [tx.businessId, actorId],
  );
  const person = actor?.person_id;
  const own: Subject[] = [{ kind: 'actor', id: actorId }];
  if (typeof person === 'string') own.push({ kind: 'person', id: person });
  const held = await holdCoveringGrants(tx, { subjects: own, collection: 'task', action: 'write' });
  return { own, taskId, held };
}

/**
 * A person's own lease stands on its holder's own live write on the task at `at`, the instant
 * read after the locks: the record layer's `personWriteLive` (`core-runtime/src/
 * lease-ownership.ts`, which records may not import). A pickup is not standing permission.
 */
export async function ownWriteStands(
  tx: TenantQuery,
  { own, taskId, held }: OwnHeld,
  at: string,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly code: 'LEASE_NOT_OWNED' }> {
  const scope = { kind: 'record', id: taskId } as const;
  const reach = await checkAuthority(tx, own, { collection: 'task', action: 'write', scope });
  const live = await tx.query<{ readonly id: string }>(
    `select id from public.grants
      where business_id = $1 and id = any($2::uuid[])
        and (expires_at is null or expires_at > $3::timestamptz)`,
    [
      tx.businessId,
      reach.ok ? reach.value.map((grant) => grant.id).filter((id) => held.includes(id)) : [],
      at,
    ],
  );
  return live.length > 0 ? { ok: true } : { ok: false, code: 'LEASE_NOT_OWNED' };
}
