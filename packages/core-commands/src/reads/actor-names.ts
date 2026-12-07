// SPDX-License-Identifier: AGPL-3.0-only
//
// Who an actor is, as a reader is told it (U116, MP-4-16): the one rule a
// task's history names its actors by, and its comments name their authors by
// (#2593). Kept here so the two can never come apart.

import type { TenantQuery } from '../../../core-records/src/index.ts';
import { INTERNAL_ROLE_KEYS, isUuid } from '../../../core-records/src/index.ts';

/** The actor's person, joined inside the actor's own business; `a` is the actor. */
export const ACTOR_PERSON_JOIN = `left join public.people p on p.business_id = a.business_id and p.id = a.person_id`;

/** A person's actor's name; an agent or the system has no person to name. */
export const ACTOR_NAME_SQL = `case when a.kind = 'person' then p.display_name end`;

/**
 * Whether the actor's person holds an active membership here in an internal
 * role (`$roles`, `INTERNAL_ROLE_KEYS`): only then is anyone told who they are.
 */
export const actorStaffSql = (roles: string): string =>
  `exists (select 1 from public.memberships m
                   where m.business_id = a.business_id and m.person_id = a.person_id
                     and m.active and m.role_key = any(${roles}::text[]))`;

/**
 * Whether this reader is told who the actor is: an internal reader, of a
 * person who is staff here. A former member, a client's person or the system
 * is not named; an outside reader (and an agent, read as one) is told no one.
 */
export const isNamed = (internal: boolean, staff: boolean): boolean => internal && staff;

/**
 * Each actor's name as this reader is told it, by actor id: the person's name
 * where `isNamed`, otherwise null. An actor of another business, or an id
 * that is no uuid, matches nothing and is absent.
 */
export async function actorNamesFor(
  tx: TenantQuery,
  actorIds: readonly string[],
  internal: boolean,
): Promise<ReadonlyMap<string, string | null>> {
  const ids = [...new Set(actorIds.filter((id) => isUuid(id)))];
  if (ids.length === 0) return new Map();
  const rows = await tx.query<{
    readonly id: string;
    readonly actor_name: string | null;
    readonly staff: boolean;
  }>(
    `select a.id, ${ACTOR_NAME_SQL} as actor_name, ${actorStaffSql('$3')} as staff
       from public.actors a
       ${ACTOR_PERSON_JOIN}
      where a.business_id = $1 and a.id = any($2::uuid[])`,
    [tx.businessId, ids, INTERNAL_ROLE_KEYS],
  );
  return new Map(rows.map((row) => [row.id, isNamed(internal, row.staff) ? row.actor_name : null]));
}
