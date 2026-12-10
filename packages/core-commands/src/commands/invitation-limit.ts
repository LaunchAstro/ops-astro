// SPDX-License-Identifier: AGPL-3.0-only
//
// The invitation rate limits (SP-14), for `invitations.ts`: at most
// `perAddressPerHour` acts on one address and `perAccountPerHour` by one
// person, counted from the audit events under the durable limiter's locks
// (`hasRoom`), so there is no counter to drift.
//
// - An address counts its applied acts.
// - A person counts their applied acts and their acts refused
//   `LOGIN_HELD_ELSEWHERE`, so nobody can ask without end whether addresses
//   have an account at another business. Any other refused act is no act.
// - The limiter's locks hold to commit only if the act's work savepoint is
//   kept. A held-elsewhere refusal rolls back to `CHECKS`, taken once the
//   limits had room, and keeps the locks it took before then, its address's
//   and the limits' (`Refused.keepsLocks`; a row locked after `CHECKS` is let
//   go, and no count reads it), so its refused audit event is written under
//   the person's limiter lock, as an applied act's is, and the next act's
//   count sees it.
//
// Every act takes these locks after its address's lock and before any
// invitation row it locks (a create's expiry of its address, a resend's row),
// so nothing holding an invitation row waits on them. The account's lock is
// shared across addresses: a row holder that wanted it could close a cycle
// with a create of another address and anything holding two rows in turn,
// such as the worker's expiry sweep.

import { hasRoom, type TenantQuery } from '../../../core-records/src/index.ts';
import { INVITATION_SEND_ACTS } from '../../../core-custody/src/index.ts';
import { refuseCommand, type CommandRefusal } from './refusal.ts';
import { refused, type HandlerOutcome } from './outcome.ts';
import { refuseHeldElsewhere } from './login-address.ts';

/** The abuse limits, per hour (SP-14). */
export const INVITATION_LIMITS = { perAddressPerHour: 3, perAccountPerHour: 30 } as const;

const limited = (name: 'email' | 'account'): HandlerOutcome =>
  refused(
    refuseCommand(
      'RATE_LIMITED',
      [name],
      [`Too many invitations for this ${name === 'email' ? 'address' : 'account'} this hour.`],
    ),
  );

/** Acts in the last hour that one of the counts below selects: `outcome` is the count's own. */
const IN_HOUR = `a.business_id = $1 and a.command = any($2::text[])
   and a.occurred_at > now() - interval '1 hour'`;

/** An address counts its applied acts. */
const ACTS_IN_HOUR = `${IN_HOUR} and a.outcome = 'applied'`;

/** A person counts their applied acts and their held-elsewhere refusals. */
const COUNTED_IN_HOUR = `${IN_HOUR} and (a.outcome = 'applied'
   or (a.outcome = 'refused' and a.refusal_code = 'LOGIN_HELD_ELSEWHERE'))`;

/** Taken once `overLimit` found room: what the act writes from here is undone if another business holds the address. */
const CHECKS = 'invitation_checks';

/** The savepoint an act takes once `overLimit` found room, before it writes. */
export async function checksAfterRoom(tx: TenantQuery): Promise<void> {
  await tx.query(`savepoint ${CHECKS}`);
}

/**
 * The held-elsewhere refusal: this act's writes and locks since `CHECKS` undone, the address and
 * limit locks it took before kept to commit.
 * `refusal` names the field the act sent the address in, `email` unless given.
 */
export async function heldElsewhereCounted(
  tx: TenantQuery,
  refusal: CommandRefusal = refuseHeldElsewhere(),
): Promise<HandlerOutcome> {
  await tx.query(`rollback to savepoint ${CHECKS}`);
  return { ...refused(refusal), keepsLocks: true };
}

async function count(tx: TenantQuery, sql: string, values: readonly unknown[]): Promise<number> {
  const [row] = await tx.query<{ n: number }>(sql, [
    tx.businessId,
    INVITATION_SEND_ACTS,
    ...values,
  ]);
  return row?.n ?? 0;
}

/** Room for one more act on this address and by this account; the locks hold to commit. */
export async function overLimit(
  tx: TenantQuery,
  address: string,
  actorId: string,
): Promise<HandlerOutcome | undefined> {
  const onAddress = {
    name: `invitation:address:${address}`,
    limit: INVITATION_LIMITS.perAddressPerHour,
    count: async (q: TenantQuery) =>
      await count(
        q,
        `select count(*)::int as n from audit_events a
           join invitations i on i.business_id = a.business_id and i.id = a.subject_record_id
          where ${ACTS_IN_HOUR} and i.address = $3`,
        [address],
      ),
  };
  if (!(await hasRoom(tx, [onAddress]))) return limited('email');
  const byAccount = {
    name: `invitation:account:${actorId}`,
    limit: INVITATION_LIMITS.perAccountPerHour,
    count: async (q: TenantQuery) =>
      await count(
        q,
        `select count(*)::int as n from audit_events a where ${COUNTED_IN_HOUR} and a.actor_id = $3`,
        [actorId],
      ),
  };
  return (await hasRoom(tx, [byAccount])) ? undefined : limited('account');
}
