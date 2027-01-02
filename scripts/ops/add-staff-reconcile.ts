// SPDX-License-Identifier: AGPL-3.0-only
//
// A correction (add-staff.ts `reconcile`): a staff login the tool's first
// version made (17 Dec 2026) has no confirmed address, no receipt and no audit
// event. This records them now, as a correction made today by the person who
// authorised it, and changes nothing the first version wrote: the login, its
// link, the membership and the grants keep their own actors and times.
//
// Before the database is touched, the provider is asked for the subject's
// user: its address must be the one given, held confirmed. Then, in one
// transaction under the access, subject and address locks, judged after the
// last wait: the authoriser; the subject is a login of this business with an
// active link to a staff member, not ended, and not an invitation's (which
// carries its own address); the person holds no other confirmed address; and
// the address's rules (add-staff-judge.ts). It writes the address confirmed
// with the operator's provenance, a `reconcile` receipt and one audit event,
// `operator.staff_reconcile`, by the authoriser. A login already corrected
// answers `already` and writes nothing. A dry run rolls it all back.

import { randomUUID } from 'node:crypto';
import type { TenantQuery } from '../../packages/core-records/src/index.ts';
import { isStaff } from '../../packages/core-records/src/index.ts';
import type { Receipt } from './add-staff-receipt.ts';
import {
  addressFree,
  audit,
  authoriser,
  confirmAddress,
  inStep,
  type Staffing,
} from './add-staff-judge.ts';
import type { StaffProvider } from './add-staff-provider.ts';
import { Refusal } from './staging-reset.ts';

export const RECONCILE_OPERATION = 'operator.staff_reconcile';

export interface Correction {
  readonly businessKey: string;
  readonly address: string;
  readonly subject: string;
  readonly grantedBy: string;
  readonly dryRun: boolean;
}

export interface Corrected {
  readonly receipt: Receipt;
  readonly already: boolean;
  readonly kept: boolean;
}

class DryRun extends Error {
  readonly made: Corrected;
  constructor(made: Corrected) {
    super('dry run');
    this.made = made;
  }
}

/** The subject's login here, its staff member, and whether either rules a correction out. */
async function staffLogin(
  tx: TenantQuery,
  subject: string,
): Promise<{ loginId: string; personId: string }> {
  const rows = await tx.query<{ login_id: string; person_id: string }>(
    `select l.id as login_id, m.person_id from public.logins l
       join public.person_logins m
         on m.business_id = l.business_id and m.login_id = l.id and m.active
      where l.business_id = $1 and l.provider = 'supabase' and l.subject = $2
        and not exists (select 1 from public.access_endings e
          where e.business_id = l.business_id and e.login_id = l.id)
      for update of l`,
    [tx.businessId, subject],
  );
  const [found] = rows;
  if (found === undefined || rows.length !== 1)
    throw new Refusal('--subject is not one live login of this business');
  if (!(await isStaff(tx, found.person_id)))
    throw new Refusal("--subject's person is not a staff member of this business");
  const invited = await tx.query(
    'select 1 from public.login_provisions where business_id = $1 and login_id = $2',
    [tx.businessId, found.login_id],
  );
  if (invited.length > 0)
    throw new Refusal('that login came from an invitation, which confirmed its address');
  return { loginId: found.login_id, personId: found.person_id };
}

/** The correction's judgement and writes, in the one transaction. */
async function correct(run: Staffing, tx: TenantQuery, correction: Correction): Promise<Corrected> {
  const granter = await authoriser(tx, correction.grantedBy);
  const { loginId, personId } = await staffLogin(tx, correction.subject);
  const [done] = await tx.query<Receipt>(
    `select * from ops.staff_provisions where business_id = $1 and login_id = $2 and kind = 'reconcile'`,
    [tx.businessId, loginId],
  );
  if (done !== undefined) return { receipt: done, already: true, kept: !correction.dryRun };
  const other = await tx.query(
    `select 1 from public.person_identifiers
      where business_id = $1 and person_id = $2 and kind = 'email' and review_state = 'confirmed'
        and retired_at is null and lower(btrim(value)) <> lower(btrim($3))`,
    [tx.businessId, personId, correction.address],
  );
  if (other.length > 0)
    throw new Refusal(
      'the person already holds another confirmed address: nothing to correct here',
    );
  await addressFree(run, tx, correction.address, personId);
  const id = randomUUID();
  const [receipt] = await tx.query<Receipt>(
    `insert into ops.staff_provisions
       (business_id, id, kind, address, granted_by_person_id, granted_by_actor_id,
        provider_subject, person_id, login_id, phase, closed_at)
     values ($1, $2, 'reconcile', lower(btrim($3)), $4, $5, $6, $7, $8, 'reconciled',
             clock_timestamp())
     returning *`,
    [
      tx.businessId,
      id,
      correction.address,
      correction.grantedBy,
      granter,
      correction.subject,
      personId,
      loginId,
    ],
  );
  if (receipt === undefined) throw new Error('add-staff: the correction was not recorded');
  await confirmAddress(tx, personId, correction.address, id);
  await audit(tx, {
    actorId: granter,
    command: RECONCILE_OPERATION,
    operationId: `${RECONCILE_OPERATION}:${id}`,
    subjectRecordId: personId,
    payload: { provisionId: id, personId, loginId, corrects: 'add-staff first version' },
  });
  return { receipt, already: false, kept: !correction.dryRun };
}

/** The correction: the provider's word first, then the one transaction. */
export async function reconcileStaff(
  run: Staffing,
  correction: Correction,
  provider: StaffProvider,
): Promise<Corrected> {
  const user = await provider.identity(correction.subject);
  if (user === null) throw new Refusal('the provider has no user with that subject');
  if (!user.confirmed) throw new Refusal("the provider has not confirmed that user's address");
  const [same] = await run.admin.execute<{ same: boolean }>(
    'select lower(btrim($1)) = lower(btrim($2)) as same',
    [user.email, correction.address],
  );
  if (same?.same !== true) throw new Refusal("--email is not the provider's address for that user");
  const locks = { address: correction.address, subject: correction.subject };
  try {
    return await inStep(run, locks, async (tx) => {
      const made = await correct(run, tx, correction);
      if (correction.dryRun) throw new DryRun(made);
      return made;
    });
  } catch (error) {
    if (error instanceof DryRun) return error.made;
    throw error;
  }
}
