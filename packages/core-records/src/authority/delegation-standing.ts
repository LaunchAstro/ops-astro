// SPDX-License-Identifier: AGPL-3.0-only
//
// Whether a delegation stands, as SQL: moved unchanged out of `delegations.ts`,
// which re-exports it, for the reads, assignments and lease re-checks that ask
// it inside their own statements.

/**
 * SQL that holds while the delegation aliased `d` stands: not revoked, handed
 * back or expired, nor its parent (children go one level deep), as
 * `checkDelegatedAuthority` asks at each of a child's calls. For what a read
 * lists or offers and what an assignment accepts, and for a lease's
 * re-check after its lock wait, judged at the instant read after the locks
 * (#2195); a call still asks `checkDelegatedAuthority` at its start.
 */
export const delegationStandsAt = (
  clock: string,
): string => `(d.revoked_at is null and d.settled_at is null and d.expires_at > ${clock}
   and (d.parent_delegation_id is null
        or exists (select 1 from public.delegations stands_parent
                    where stands_parent.business_id = d.business_id
                      and stands_parent.id = d.parent_delegation_id
                      and stands_parent.revoked_at is null and stands_parent.settled_at is null
                      and stands_parent.expires_at > ${clock})))`;

/** Judged as the statement starts, so a read after a lock wait sees an expiry during it. */
export const DELEGATION_STANDS: string = delegationStandsAt('statement_timestamp()');

/**
 * `DELEGATION_STANDS` on the clock as it is evaluated, not the statement's
 * start: for a write that may wait on a lock within the statement, so an
 * expiry during the wait counts.
 */
export const DELEGATION_STANDS_AT_CHECK: string = delegationStandsAt('clock_timestamp()');
