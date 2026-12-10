// SPDX-License-Identifier: AGPL-3.0-only
//
// The client reach both client lists share (`clientsReached` and
// `clientBook`): the SQL that finds the caller's live grants in this business
// and the clients they reach, and its five parameters. Who sees which client
// is decided here, inside the query, and nowhere else.

import type { TenantQuery } from '../tenancy/database.ts';
import { EFFECTIVE, type Subject } from '../authority/grants.ts';

/**
 * The subjects' live grants in this business (`mine`), from `EFFECTIVE`, the
 * grant check's own expression: `$1` the business, `$2` and `$3` the subjects.
 */
export const REACH: string = `${EFFECTIVE},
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
export const REACHED_CLIENTS: string = `left join public.clients c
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
export function reachParams(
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
