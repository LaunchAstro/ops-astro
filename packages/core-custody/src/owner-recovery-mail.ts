// SPDX-License-Identifier: AGPL-3.0-only
//
// The mail that tells the named owner their second sign-in step was taken off
// with the recovery login (#4075). It is owed by the reset row itself
// (`factor_resets.recovery_request_id`), written in the act's own transaction,
// so no crash loses it; the job's id is the reset's, so it is made once. It
// goes to the owner's confirmed address in use, says when, holds no secret and no link that
// signs in, and is owed for a day: an older one would tell nobody anything.

import { lockAccess, type BusinessId, type Database } from '../../core-records/src/index.ts';
import { reserveFresh, sendRoute } from './broker-email-route.ts';
import { roomFor } from './email-class.ts';
import type { EmailTiming } from './email-timing.ts';
import {
  OWED_RECOVERY_MAIL,
  recoveryMailDetails,
  type OwedRecovery,
} from './owner-recovery-mail-rows.ts';
import { activeWorker } from './worker-standing.ts';

/** Stages the mail of each recovery that has none yet. The worker owns delivery and retry. */
export async function prepareOwnerRecoveryMail(
  database: Database,
  business: BusinessId,
  worker: string,
  { broker, mail }: EmailTiming,
  stop?: AbortSignal,
): Promise<void> {
  if (mail.recipientClasses !== undefined && !mail.recipientClasses.includes('staff')) return;
  const route = sendRoute(broker, mail);
  const { outbox } = mail;
  if (typeof route === 'string' || outbox === undefined) return;
  const rows = await database.withBusiness(
    business,
    async (tx) =>
      await tx.query<OwedRecovery>(
        `${OWED_RECOVERY_MAIL} and not exists (select 1 from ops.mail_jobs j
            where j.business_id = f.business_id and j.id = f.id)
          order by f.reset_at, f.id limit 5`,
        [business],
      ),
  );
  for (const row of rows) {
    if (stop?.aborted === true) return;
    // oxlint-disable-next-line no-await-in-loop -- ordered, bounded reservations
    await reserveFresh(database, business, mail.sender, async (tx) => {
      await lockAccess(tx, 'shared');
      const owed = await recoveryMailDetails(tx, row.login, row.id);
      if (owed === undefined || !(await activeWorker(tx, worker))) return false;
      if (!(await roomFor(tx, route.operation)())) return false;
      await outbox.stage(tx, {
        source: { kind: 'recovery', sourceId: owed.login, tokenId: owed.id, at: owed.at },
        to: owed.address,
        address: new URL('/settings', mail.appOrigin).href,
      });
      return true;
    });
  }
}
