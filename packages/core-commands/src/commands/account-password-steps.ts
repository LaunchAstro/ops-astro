// SPDX-License-Identifier: AGPL-3.0-only
//
// C40's reset (account-password.ts): step 5's admission, and step 6 in each
// business: the sessions seen there end, and in the token's business the one
// audit row.

import {
  endOtherSeenSessions,
  endSeenSessions,
  lockAccess,
  openResetWindow,
  providerTimeTrusted,
  type BusinessId,
  type Database,
  type Session,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import { admittedBy, type Admit } from '../../../core-custody/src/index.ts';
import { payloadDigest } from '../../../core-digest/src/index.ts';
import { writeAuditEvent, type WrittenAuditEvent } from './audit.ts';

/**
 * Step 5's admission: custody sets the password only while, under the access lock shared, no
 * access ending names the login in the token's business. An ending committed after the spend
 * sends nothing (`seen.ended`); one started after this waits until custody holds the request.
 */
export function whileUnended(
  database: Database,
  business: BusinessId,
  subject: string,
  seen: { ended?: boolean },
): Admit {
  return admittedBy(
    async (work) => await database.withBusiness(business, work),
    async (tx) => {
      await lockAccess(tx, 'shared');
      const [ended] = await tx.query<{ n: number }>(
        `select count(*)::int as n from access_endings e
           join logins l on l.business_id = e.business_id and l.id = e.login_id
          where e.business_id = $1 and l.subject = $2`,
        [business, subject],
      );
      seen.ended = ended?.n !== 0;
      return !seen.ended;
    },
  );
}

/** What a password not set answers: refused by the provider, an ending that won, a fault. */
export const UNSET = {
  refused: 'RESET_PASSWORD_REFUSED',
  ended: 'RESET_LINK_INVALID',
  fault: 'RESET_UNAVAILABLE',
} as const;

/** The audit command a reset's password set records. */
export const RESET_COMMAND = 'account.password_changed';

/**
 * Step 6: the sessions seen in a business end; given the `subject` (a reset
 * that set nothing), every session signed in until now too, to the instant
 * (0063), as the settle's second is not.
 */
export const endIn = async (tx: TenantQuery, session: Session, subject?: string): Promise<number> =>
  await (subject === undefined
    ? endSeenSessions(tx, session.personId, undefined, 'end_others')
    : endOtherSeenSessions(tx, session.personId, undefined, 'end_others', subject));

/**
 * Step 6 in the token's business. With no provider time to trust, set or not,
 * an old password's session on a fast provider clock cannot be told from a
 * new one, so the login ends to the skew minute (#1042).
 */
export const endInOwn = async (
  tx: TenantQuery,
  session: Session,
  subject: string,
  providerAt: Date | undefined,
): Promise<number> =>
  await endIn(tx, session, (await providerTimeTrusted(tx, providerAt)) ? undefined : subject);

/** Step 6's one audit row, in the token's business. */
export const audited = async (tx: TenantQuery, session: Session): Promise<WrittenAuditEvent> =>
  await writeAuditEvent(tx, {
    actorId: session.actorId,
    command: RESET_COMMAND,
    outcome: 'applied',
    refusalCode: null,
    payloadDigest: payloadDigest({ command: RESET_COMMAND, person: session.personId }),
  });

/** The reset window and its conservative deadline on this host. */
export async function openPasswordWindow(
  tx: TenantQuery,
  subject: string,
): Promise<{ readonly window: string; readonly deadlineAt: number }> {
  const window = await openResetWindow(tx, subject);
  const at = Date.now();
  const [open] = await tx.query<{ left_ms: number }>(
    `select (extract(epoch from open_until - clock_timestamp()) * 1000)::float8 as left_ms
       from ops.subject_resets where id = $1`,
    [window],
  );
  return { window, deadlineAt: Math.floor(at + (open?.left_ms ?? 0)) };
}
