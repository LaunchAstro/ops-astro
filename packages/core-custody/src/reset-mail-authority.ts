// SPDX-License-Identifier: AGPL-3.0-only
import { lockLoginFactors, type TenantQuery } from '../../core-records/src/index.ts';
import { mailAddressDigest } from './mail-outbox.ts';
import { resetLoginsAt, resetLoginAdmitted, resetMailDetails } from './password-reset-login.ts';

/** The mail dispatcher already holds the business access lock. */
export async function holdResetMail(tx: TenantQuery, loginId: string | null): Promise<boolean> {
  const [login] = await tx.query<{ subject: string }>(
    'select subject from public.logins where business_id = $1 and id = $2',
    [tx.businessId, loginId],
  );
  if (login === undefined) return false;
  await lockLoginFactors(tx, login.subject);
  await tx.query(
    'select login_id from public.password_reset_requests where business_id = $1 and login_id = $2 for share',
    [tx.businessId, loginId],
  );
  return true;
}

export async function resetMailAllowed(
  tx: TenantQuery,
  job: {
    readonly source_id: string | null;
    readonly token_id: string | null;
    readonly address_digest: string;
    readonly recipient_class: string;
  },
): Promise<boolean> {
  const details = await resetMailDetails(tx, job.source_id, job.token_id);
  if (
    details === undefined ||
    details.recipientClass !== job.recipient_class ||
    mailAddressDigest(details.address) !== job.address_digest
  )
    return false;
  const logins = await resetLoginsAt(tx, details.address);
  const login = logins[0];
  return (
    logins.length === 1 && login?.id === job.source_id && (await resetLoginAdmitted(tx, login))
  );
}
