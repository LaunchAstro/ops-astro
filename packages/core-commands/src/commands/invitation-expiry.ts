// SPDX-License-Identifier: AGPL-3.0-only
//
// C39-T: `invitation expired`, the system's write. A pending invitation whose
// lifetime has passed is ended by the business's worker, never by a person's
// grant, with one audit event per invitation in the same transaction. A pass
// is idempotent: an expired invitation is not pending, so a second pass finds
// nothing. `invitation.create` runs the same expiry over its own address first,
// so a lapsed invitation never blocks a new one; `client_login.invite` over its
// address and its client's, in the one statement, before any audit event takes
// the chain. The worker's sweep skips a row an act holds (next pass ends it),
// so it never waits on a row while it holds the chain, and it takes no limit
// lock: an act waiting on a limit holds no invitation row (`invitation-limit.ts`),
// so the sweep ends that act's lapsed invitation too. A lifetime is judged
// on the clock, so one that passed while the act waited for its locks counts.

import { payloadDigest } from '../../../core-digest/src/index.ts';
import type { Database, TenantQuery } from '../../../core-records/src/index.ts';
import { writeAuditEvent } from './audit.ts';
import { workerActor } from './conversation-lifecycle.ts';

export const EXPIRE_OPERATION = 'invitation.expire';

/** End the business's lapsed pending invitations, or those of one address (or one client). */
export async function expireDue(
  tx: TenantQuery,
  address?: string,
  clientId?: string,
): Promise<readonly string[]> {
  const sweep = address === undefined && clientId === undefined;
  const ended = await tx.query<{ id: string }>(
    `update invitations set state = 'expired', ended_at = now(), revision = revision + 1
      where business_id = $1 and state = 'pending' and expires_at <= clock_timestamp()
        and id in (select id from invitations
                    where business_id = $1 and state = 'pending' and expires_at <= clock_timestamp()
                      and ($2::text is null or address = $2 or client_id = $3::uuid)
                    for update ${sweep ? 'skip locked' : ''})
      returning id`,
    [tx.businessId, address ?? null, clientId ?? null],
  );
  if (ended.length === 0) return [];
  const actorId = await workerActor(tx);
  for (const { id } of ended) {
    // One event per invitation, in turn: the chain's trigger orders them.
    // eslint-disable-next-line no-await-in-loop
    await writeAuditEvent(tx, {
      actorId,
      command: EXPIRE_OPERATION,
      operationId: `${EXPIRE_OPERATION}:${id}`,
      outcome: 'applied',
      subjectRecordId: id,
      payloadDigest: payloadDigest({ invitationId: id }),
    });
  }
  return ended.map((row) => row.id);
}

/** One pass over one business, as its worker. */
export async function expireInvitations(
  database: Database,
  businessId: string,
): Promise<readonly string[]> {
  return await database.withBusiness(businessId, async (tx) => await expireDue(tx));
}
