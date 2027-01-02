// SPDX-License-Identifier: AGPL-3.0-only
//
// The staff tool's receipts (`ops.staff_provisions`, add-staff.ts): the row,
// its phase moved on, and an admission's open or finished receipt found by
// its address.

import type { TenantQuery } from '../../packages/core-records/src/index.ts';
import { Refusal } from './staging-reset.ts';

/** What an admission is asked to do, read before anything connects. */
export interface Admission {
  readonly businessKey: string;
  readonly address: string;
  readonly name: string;
  readonly grantedBy: string;
  readonly dryRun: boolean;
}

/** One row of `ops.staff_provisions`. */
export interface Receipt {
  readonly id: string;
  readonly business_id: string;
  readonly kind: 'admit' | 'reconcile';
  readonly address: string;
  readonly display_name: string | null;
  readonly granted_by_person_id: string;
  readonly granted_by_actor_id: string;
  readonly provider_subject: string | null;
  readonly person_id: string | null;
  readonly login_id: string | null;
  readonly phase: 'reserved' | 'user_made' | 'admitted' | 'reconciled';
}

/** The receipt's phase moved on, in the step's transaction. */
export const advance = async (
  tx: TenantQuery,
  id: string,
  set: string,
  values: readonly unknown[],
): Promise<Receipt> => {
  const [row] = await tx.query<Receipt>(
    `update ops.staff_provisions set ${set}, updated_at = clock_timestamp()
      where business_id = $1 and id = $2 returning *`,
    [tx.businessId, id, ...values],
  );
  if (row === undefined) throw new Error('add-staff: the receipt is gone');
  return row;
};

/** The address's open admission, locked, in any business; refused when its arguments differ. */
export async function openReceipt(
  tx: TenantQuery,
  admission: Admission,
): Promise<Receipt | undefined> {
  const [open] = await tx.query<Receipt>(
    `select * from ops.staff_provisions where address = lower(btrim($1)) and closed_at is null
      for update`,
    [admission.address],
  );
  if (open === undefined) return undefined;
  if (
    open.business_id !== tx.businessId ||
    open.kind !== 'admit' ||
    open.display_name !== admission.name ||
    open.granted_by_person_id !== admission.grantedBy
  )
    throw new Refusal(
      'an open admission for this address was started with other arguments: run it again with those',
    );
  return open;
}

/** This business's closed admission of the address whose login is still linked, if any. */
export async function admittedReceipt(
  tx: TenantQuery,
  address: string,
): Promise<Receipt | undefined> {
  const [done] = await tx.query<Receipt>(
    `select r.* from ops.staff_provisions r
      where r.business_id = $1 and r.kind = 'admit' and r.phase = 'admitted'
        and r.address = lower(btrim($2))
        and exists (select 1 from public.person_logins m
          where m.business_id = r.business_id and m.login_id = r.login_id and m.active)
      order by r.created_at desc limit 1`,
    [tx.businessId, address],
  );
  return done;
}
