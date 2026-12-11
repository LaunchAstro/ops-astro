// SPDX-License-Identifier: AGPL-3.0-only
import type { BusinessId, Database } from '../../core-records/src/index.ts';
import type { MailSettings } from './broker-email.ts';
import { PASSWORD_LINK_TOKENS_MOST, LIVE, OWED, UNSENT } from './password-link-rows.ts';
import { activeWorker } from './worker-standing.ts';

export async function owedPasswordLinks(
  database: Database,
  businessId: BusinessId,
  workerActorId: string,
  mail: MailSettings,
  limit: number | null,
): Promise<readonly string[] | undefined> {
  return await database.withBusiness(businessId, async (tx) =>
    (await activeWorker(tx, workerActorId))
      ? (
          await tx.query<{ readonly id: string }>(
            `select f.id from public.first_password_links f
              where f.business_id = $1 and ${LIVE} and ${OWED}
                and ($5::text[] is null or exists (select 1 from public.login_provisions p
                  join public.invitations i on i.business_id = p.business_id and i.id = p.invitation_id
                  where p.business_id = f.business_id and p.id = f.provision_id
                    and case when i.client_id is null then 'staff' else 'client' end = any($5)))
              order by f.created_at, f.id limit $4`,
            [
              tx.businessId,
              UNSENT,
              PASSWORD_LINK_TOKENS_MOST,
              limit,
              mail.recipientClasses ?? null,
            ],
          )
        ).map((row) => row.id)
      : undefined,
  );
}
