// SPDX-License-Identifier: AGPL-3.0-only
//
// #1999 D3, one email one login: an address becomes a login in one business
// only. Every act that makes or extends a hold on an address (an invitation
// made or resent, an accept, the agent login tool's provider user) takes the
// address's own lock first in its own work, then asks whether another
// business holds it, and refuses with one answer if so.
//
// - The lock is one key per address across every business, exclusive. An
//   act that makes or extends a hold keeps it until its transaction commits,
//   so two such acts on one address key, in any businesses, run one after the
//   other and the second sees what the first committed. A refused act's
//   command work rolls back to its savepoint, which lets the lock go before
//   its own transaction ends; it made no hold, so nothing is admitted twice.
//   An invitation's held-elsewhere refusal keeps it to commit instead, with
//   the limiter's lock its count is read under (`invitations.ts`).
//   Nothing taken before it is taken after it by another holder of the key.
// - One key per address means one key per trimmed, lower-cased address. The
//   lookup compares addresses its own way; the two agree for plain ASCII
//   addresses, and one folding for both is #2761.
// - The ask is one statement, run after the lock is granted, so it reads a
//   fresh snapshot (read committed): `login_address_held_elsewhere` (#2752),
//   which answers true when a business other than this one holds the
//   address as a live pending invitation or as the confirmed address of a
//   person with an active login, and when no business is set. It never says
//   which business or which kind: the refusal is the same whatever it was.
// - An answer of null or no row reads as held: the rule fails closed.

import { advisoryLock, type TenantQuery } from '../../../core-records/src/index.ts';
import { refuseCommand, type CommandRefusal } from './refusal.ts';

/** The one fix the refusal offers, whatever held the address. */
export const HELD_ELSEWHERE_FIX =
  'This address already has an Ops Astro account with another business. Use a different address for this business.';

/** The address's lock key: trimmed and lower-cased, as invitations store it (one folding with the lookup: #2761). */
const keyOf = (address: string): string => `login-address:${address.trim().toLowerCase()}`;

/** The address's lock, exclusive, kept to commit unless its savepoint rolls back. Take it before the act's own rows. */
export async function lockLoginAddress(
  tx: Pick<TenantQuery, 'query'>,
  address: string,
): Promise<void> {
  await advisoryLock(tx, keyOf(address));
}

/** Whether another business holds `address`, asked after `lockLoginAddress`. */
export async function heldElsewhere(
  tx: Pick<TenantQuery, 'query'>,
  address: string,
): Promise<boolean> {
  const [row] = await tx.query<{ held: boolean | null }>(
    'select public.login_address_held_elsewhere($1) as held',
    [address],
  );
  return row?.held !== false;
}

/** The one refusal for an address another business holds. */
export function refuseHeldElsewhere(): CommandRefusal {
  return refuseCommand('LOGIN_HELD_ELSEWHERE', ['email'], [HELD_ELSEWHERE_FIX]);
}
