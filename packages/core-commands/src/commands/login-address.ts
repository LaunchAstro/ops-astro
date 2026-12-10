// SPDX-License-Identifier: AGPL-3.0-only
//
// #1999 D3, one email one login: an address becomes a login in one business
// only. Every act that makes or extends a hold on an address (an invitation
// made or resent, an accept, the agent login tool's provider user) takes the
// address's own lock first in its own work, then asks whether another
// business holds it, and refuses with one answer if so.
//
// - The lock is one key per address across every business, exclusive, a
//   transaction lock. An act that makes or extends a hold keeps it to commit,
//   so two such acts on one key, in any businesses, run one after the other
//   and the second sees what the first committed. Nothing taken before it is
//   taken after it by another holder of the key. Which rollback lets it go
//   earlier depends on where the act took it:
//   - an invitation's create and resend, and a client login's, take it inside
//     the envelope's `command_work` savepoint (`envelope.ts`). A refusal rolls
//     that savepoint back, which lets the lock go before the transaction ends;
//     the act made no hold, so nothing is admitted twice. A held-elsewhere
//     refusal keeps its locks to commit instead, with the limiter's lock its
//     count is read under (`invitation-limit.ts`).
//   - the accept takes it in `heldLive`, before its `accept_seat` savepoint
//     exists, so a held-elsewhere refusal or a seat rolled back keeps it until
//     the transaction ends (`invitation-accept.ts`).
//   - the agent login tool's provider phase keeps it until its enclosing
//     transaction ends (`scripts/ops/agent-login-acting.ts`).
// - The key is the address as the lookup folds it: the database's own
//   `lower(btrim())`, read in a statement of its own before the lock, so two
//   spellings the lookup treats as one address take one key. JavaScript's
//   `trim().toLowerCase()` folds some of them apart (a final capital sigma,
//   a dotted capital I).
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

/** The address's lock key, folded by the database as `login_address_held_elsewhere` folds it. */
async function keyOf(tx: Pick<TenantQuery, 'query'>, address: string): Promise<string> {
  const [row] = await tx.query<{ key: string }>(
    "select 'login-address:' || pg_catalog.lower(pg_catalog.btrim($1::text)) as key",
    [address],
  );
  if (row === undefined) throw new Error('the address lock key was not read');
  return row.key;
}

/**
 * The address's lock, exclusive. Take it before the act's own rows; which
 * rollback lets it go before commit is in this file's header.
 */
export async function lockLoginAddress(
  tx: Pick<TenantQuery, 'query'>,
  address: string,
): Promise<void> {
  await advisoryLock(tx, await keyOf(tx, address));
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
