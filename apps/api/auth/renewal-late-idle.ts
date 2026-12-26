// SPDX-License-Identifier: AGPL-3.0-only
//
// Which ending a renewal tells of a session that is over: idle when its idle
// end alone ended it, also when the limit passed while the provider answered
// (`renewal.ts`), and expired for every other.

import {
  endedIdle,
  endRenewal,
  holdRenewal,
  idleEnded,
  standingOf,
  type TenantQuery,
  type VerifiedSubject,
} from '../../../packages/core-records/src/index.ts';
import {
  isCommandRefusal,
  type CommandRefusal,
} from '../../../packages/core-commands/src/index.ts';
import { expired } from './renewal-custody.ts';

/**
 * A session whose row is gone: idle when an idle end alone ended it, else as any
 * ending. A person whose access was ended is told that, never idle, so their
 * drafts go; it is the one other refusal the page reads as an ending.
 */
export async function gone(tx: TenantQuery, presented: VerifiedSubject): Promise<CommandRefusal> {
  if (!(await endedIdle(tx, presented))) return expired();
  const standing = await standingOf(tx, presented, 'required');
  return isCommandRefusal(standing) && standing.code === 'AUTH_ACCESS_ENDED'
    ? standing
    : idleEnded();
}

/**
 * A standing refused after the provider answered: a session past its idle limit
 * is ended for good, as idle, as the renewal's first transaction ends it. `gone`
 * still answers any other ending of that session; every other refusal stays itself.
 */
export async function lateRefusal(
  tx: TenantQuery,
  presented: VerifiedSubject,
  refusal: CommandRefusal,
): Promise<CommandRefusal> {
  if (refusal.code !== 'AUTH_SESSION_EXPIRED') return refusal;
  const sessionId = presented.sessionId ?? '';
  // Read again: the limit may have passed since the row was first held.
  const held = await holdRenewal(tx, sessionId);
  if (held?.idle !== true) return refusal;
  await endRenewal(tx, sessionId, 'idle');
  return await gone(tx, presented);
}
