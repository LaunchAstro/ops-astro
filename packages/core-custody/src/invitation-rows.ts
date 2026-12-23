// SPDX-License-Identifier: AGPL-3.0-only
//
// An invitation's send, as its rows see it (C39-T, `broker-invitation.ts`):
// each attempt's observation, the lifetime judged after each lock wait, and
// the read just before custody is asked.

import {
  TEST_ONLY,
  type BusinessId,
  type Database,
  type TenantQuery,
} from '../../core-records/src/index.ts';
import { lapsed, type Reading } from './email-class.ts';

/**
 * One observation, stamped when it is written (`clock_timestamp()`), not when its transaction
 * began: an `asked` counts toward the ceiling from its reservation, however long the send waited
 * on the invitation's lock before it, as `recordAsked` stamps an inbox ask.
 */
export async function recordAttempt(
  tx: TenantQuery,
  asked: { readonly invitationId: string; readonly tokenId: string },
  seen: { readonly state: string; readonly evidence?: string | null },
): Promise<string> {
  const [row] = await tx.query<{ id: string }>(
    `insert into invitation_delivery_attempts
       (business_id, id, invitation_id, token_id, state, evidence, observed_at)
     values ($1, gen_random_uuid(), $2, $3, $4, $5, clock_timestamp()) returning id`,
    [tx.businessId, asked.invitationId, asked.tokenId, seen.state, seen.evidence ?? null],
  );
  return row?.id ?? '';
}

/**
 * Whether the invitation's lifetime is still running, judged by a statement of its own after each
 * lock the send waits on (the invitation's row, the email limit, then a hook message's claim): a
 * send that waited is judged when it got the lock, never when its transaction began, and never by
 * a lock statement's own reading taken before the wait.
 */
export async function liveNow(tx: TenantQuery, invitationId: string): Promise<boolean> {
  const [row] = await tx.query<{ live: boolean }>(
    `select expires_at > clock_timestamp() as live from invitations
      where business_id = $1 and id = $2`,
    [tx.businessId, invitationId],
  );
  return row?.live === true;
}

/**
 * SQL, true while the first-client gate lets custody mail a client: on real data with no item
 * open, or made-up with the owner's test mark, as `gateDecision` judges a command. It fails
 * closed: an installation the readiness function cannot read mails none.
 */
export const GATE_LETS_CLIENT_MAIL: string = `coalesce(
     (select case r.mode when 'real' then cardinality(r.open_items) = 0
                         when 'made-up' then ${TEST_ONLY} end
        from public.first_client_readiness() r), false)`;

/**
 * True of an invitation row aliased `i` whose send the first-client gate lets go: a team
 * invitation always, a client's only while `GATE_LETS_CLIENT_MAIL`.
 */
export const GATE_LETS_SEND: string = `(i.client_id is null or ${GATE_LETS_CLIENT_MAIL})`;

/**
 * Why a reserved email may not go now, or undefined, judged just before custody is asked. The
 * invitation's lock ended with the reservation's transaction, so this read is the point a revoke,
 * an acceptance or the expiry is ordered against: one committed before it sends nothing, one after
 * it meets a link enrolment refuses. The fence on the reservation (`lapsed`) is read last.
 */
export async function undispatchable(
  database: Database,
  businessId: BusinessId,
  invitationId: string,
  reserved: Reading,
): Promise<'not_pending' | 'expired' | undefined> {
  const [row] = await database.withBusiness(
    businessId,
    async (tx) =>
      await tx.query<{ live: boolean }>(
        `select state = 'pending' and expires_at > clock_timestamp() and ${GATE_LETS_SEND} as live
           from invitations i
          where business_id = $1 and id = $2`,
        [tx.businessId, invitationId],
      ),
  );
  if (row?.live !== true) return 'not_pending';
  return lapsed(reserved) ? 'expired' : undefined;
}
