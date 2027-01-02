// SPDX-License-Identifier: AGPL-3.0-only
//
// An admission's steps (add-staff.ts), each its own transaction under the
// locks add-staff-judge.ts takes, each judging everything again after its
// last wait:
//
// 1. Reserve: the authoriser, the first-client gate and the address's rules,
//    then the admission's receipt (`ops.staff_provisions`, phase `reserved`).
//    Its id is the operation's. Nothing exists at the provider yet.
// 2. Provide: the provider user, made with the receipt's id as its marker and
//    its address confirmed (no mail), or found again by that marker. The
//    subject is kept on the receipt (`user_made`).
// 3. Admit: the person, acting identity, confirmed address (source
//    `operator`, the receipt its source), login, the login's link and a
//    `member` membership, the Access screen's staff preset granted by the
//    authoriser, and three audit events: `operator.staff_admit` and
//    `access.grant_preset` by the authoriser, `login.create` by the
//    business's worker as invitation acceptance writes it. The receipt closes
//    (`admitted`) in the same transaction.
//
// A rerun for the same address resumes the open receipt from its phase, so a
// stop after the provider user was made never makes a second one. A dry run
// takes the same locks and judges the same rules, then writes step 3 with a
// stand-in subject (the receipt's own once one is made) and rolls it all back:
// no provider call and nothing kept.

import { randomUUID } from 'node:crypto';
import type { TenantQuery } from '../../packages/core-records/src/index.ts';
import type { StaffProvider } from './add-staff-provider.ts';
import {
  addressFree,
  authoriser,
  gateOpen,
  inStep,
  subjectFree,
  type At,
  type Staffing,
} from './add-staff-judge.ts';
import {
  admittedReceipt,
  advance,
  openReceipt,
  type Admission,
  type Receipt,
} from './add-staff-receipt.ts';
import { seat, STAFF_GRANTS } from './add-staff-seat.ts';
import { Refusal } from './staging-reset.ts';

export type { Admission } from './add-staff-receipt.ts';

export interface Admitted {
  readonly receipt: Receipt;
  readonly grants: number;
  readonly already: boolean;
  readonly kept: boolean;
}

class DryRun extends Error {
  readonly made: Admitted;
  constructor(made: Admitted) {
    super('dry run');
    this.made = made;
  }
}

/** Step 1, judged: the open receipt resumed, a new one reserved, or the finished one. */
async function reserve(
  run: Staffing,
  tx: TenantQuery,
  admission: Admission,
): Promise<Receipt | { already: Receipt }> {
  const granter = await authoriser(tx, admission.grantedBy);
  await gateOpen(tx);
  const open = await openReceipt(tx, admission);
  if (open === undefined) {
    const done = await admittedReceipt(tx, admission.address);
    if (done !== undefined) return { already: done };
  }
  await addressFree(run, tx, admission.address, null);
  if (open !== undefined) return open;
  const [made] = await tx.query<Receipt>(
    `insert into ops.staff_provisions
       (business_id, kind, address, display_name, granted_by_person_id, granted_by_actor_id, phase)
     values ($1, 'admit', lower(btrim($2)), $3, $4, $5, 'reserved') returning *`,
    [tx.businessId, admission.address, admission.name, admission.grantedBy, granter],
  );
  if (made === undefined) throw new Error('add-staff: the receipt was not reserved');
  return made;
}

/** The receipt locked, and the rules judged again after this step's waits. */
async function rejudged(
  run: Staffing,
  tx: TenantQuery,
  admission: Admission,
  id: string,
): Promise<{ receipt: Receipt; granter: string }> {
  const granter = await authoriser(tx, admission.grantedBy);
  await gateOpen(tx);
  const [receipt] = await tx.query<Receipt>(
    'select * from ops.staff_provisions where business_id = $1 and id = $2 for update',
    [tx.businessId, id],
  );
  if (receipt === undefined) throw new Error('add-staff: the receipt is gone');
  if (receipt.phase !== 'admitted') await addressFree(run, tx, admission.address, null);
  return { receipt, granter };
}

/** Step 2: the provider user for a reserved receipt, its subject kept. */
async function provide(
  run: Staffing,
  admission: Admission,
  reserved: Receipt,
  options: { provider: StaffProvider; password: () => string; at: At },
): Promise<Receipt> {
  const locks = { address: admission.address, access: 'shared' as const };
  return await inStep(run, locks, async (tx) => {
    const { receipt } = await rejudged(run, tx, admission, reserved.id);
    if (receipt.phase !== 'reserved') return receipt;
    const password = options.password();
    if (password.length < 16)
      throw new Refusal('STAFF_PASSWORD from custody is missing or under 16 characters');
    const subject = await options.provider.userFor(receipt, password);
    await options.at('provider');
    await subjectFree(tx, subject, null);
    return await advance(tx, receipt.id, "provider_subject = $3, phase = 'user_made'", [subject]);
  });
}

/** Step 3, judged under the subject's lock too. */
async function admit(run: Staffing, admission: Admission, made: Receipt): Promise<Receipt> {
  const subject = made.provider_subject ?? '';
  return await inStep(run, { address: admission.address, subject }, async (tx) => {
    const { receipt, granter } = await rejudged(run, tx, admission, made.id);
    if (receipt.phase !== 'user_made') return receipt;
    await subjectFree(tx, subject, null);
    return await seat(tx, receipt, granter, subject);
  });
}

/** The whole admission, from wherever its receipt stands. */
export async function admitStaff(
  run: Staffing,
  admission: Admission,
  options: { provider: StaffProvider; password: () => string; at: At },
): Promise<Admitted> {
  if (admission.dryRun) return await rehearse(run, admission);
  const reserved = await inStep(
    run,
    { address: admission.address },
    async (tx) => await reserve(run, tx, admission),
  );
  if ('already' in reserved)
    return { receipt: reserved.already, grants: STAFF_GRANTS.length, already: true, kept: true };
  await options.at('reserved');
  let receipt = reserved;
  if (receipt.phase === 'reserved') receipt = await provide(run, admission, receipt, options);
  await options.at('user_made');
  if (receipt.phase === 'user_made') receipt = await admit(run, admission, receipt);
  return { receipt, grants: STAFF_GRANTS.length, already: false, kept: true };
}

/** The dry run: steps 1 and 3 in one transaction, a stand-in subject, everything rolled back. */
async function rehearse(run: Staffing, admission: Admission): Promise<Admitted> {
  try {
    await inStep(run, { address: admission.address }, async (tx) => {
      const reserved = await reserve(run, tx, admission);
      if ('already' in reserved)
        throw new DryRun({
          receipt: reserved.already,
          grants: STAFF_GRANTS.length,
          already: true,
          kept: false,
        });
      const subject = reserved.provider_subject ?? randomUUID();
      await subjectFree(tx, subject, null);
      const granter = await authoriser(tx, admission.grantedBy);
      const receipt = await seat(tx, reserved, granter, subject);
      throw new DryRun({ receipt, grants: STAFF_GRANTS.length, already: false, kept: false });
    });
  } catch (error) {
    if (error instanceof DryRun) return error.made;
    throw error;
  }
  throw new Error('add-staff: the dry run kept its transaction');
}
