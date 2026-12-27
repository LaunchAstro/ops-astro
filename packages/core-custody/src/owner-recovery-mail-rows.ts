// SPDX-License-Identifier: AGPL-3.0-only
//
// The rows the named owner's mail is owed by (#4075, `owner-recovery-mail.ts`),
// apart from it so the outbox reads them without the sending path.

import type { TenantQuery } from '../../core-records/src/index.ts';

export interface OwedRecovery {
  readonly id: string;
  readonly login: string;
  readonly address: string;
  /** When the second step was taken off. */
  readonly at: Date;
  readonly expires: Date;
}

/** The recoveries of the last day, each with the owner's confirmed address in use. */
export const OWED_RECOVERY_MAIL = `select f.id, f.login_id as login, f.reset_at as at,
    f.reset_at + interval '24 hours' as expires,
    (select p.value from public.person_identifiers p
      where p.business_id = f.business_id and p.person_id = f.person_id
        and p.kind = 'email' and p.review_state = 'confirmed' and p.retired_at is null
      order by p.last_observed_at desc, p.id limit 1) as address
   from public.factor_resets f
  where f.business_id = $1 and f.recovery_request_id is not null
    and f.reset_at > clock_timestamp() - interval '24 hours'`;

/** The reset's mail while it is still owed, with the owner's address as it stands now. */
export async function recoveryMailDetails(
  tx: TenantQuery,
  loginId: string | null,
  resetId: string | null,
): Promise<OwedRecovery | undefined> {
  const [row] = await tx.query<OwedRecovery>(
    `${OWED_RECOVERY_MAIL} and f.id = $2::uuid and f.login_id = $3::uuid`,
    [tx.businessId, resetId, loginId],
  );
  return row === undefined || row.address === null ? undefined : row;
}
