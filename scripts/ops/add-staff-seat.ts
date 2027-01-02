// SPDX-License-Identifier: AGPL-3.0-only
//
// An admission's writes (add-staff-admit.ts, step 3), in the step's one
// transaction: the staff member's person, acting identity, confirmed address
// (source `operator`, the receipt its source), login, the login's link by the
// authoriser and a `member` membership; the Access screen's staff preset,
// each key through `grantAccess` as `access.grant_preset` gives it, by the
// authoriser; three audit events, `operator.staff_admit` and
// `access.grant_preset` by the authoriser and `login.create` by the business's
// worker as invitation acceptance writes it; and the receipt closed.

import { randomUUID } from 'node:crypto';
import { LOGIN_CREATE_OPERATION } from '../../packages/core-commands/src/index.ts';
import { workerActor } from '../../packages/core-commands/src/commands/conversation-lifecycle.ts';
import {
  grantAccess,
  type Action,
  type TenantQuery,
} from '../../packages/core-records/src/index.ts';
import { ACCESS_PRESETS } from '../../packages/core-wire/src/index.ts';
import { audit, confirmAddress } from './add-staff-judge.ts';
import { advance, type Receipt } from './add-staff-receipt.ts';
import { Refusal } from './staging-reset.ts';

export const ADMIT_OPERATION = 'operator.staff_admit';
const PRESET_OPERATION = 'access.grant_preset';

/** The Access screen's staff preset (`ACCESS_PRESETS.staff`), in its order. */
export const STAFF_GRANTS: readonly (readonly [string, Action])[] = (
  ACCESS_PRESETS['staff'] ?? []
).map((key) => key.split(':') as [string, Action]);

interface Seated {
  readonly personId: string;
  readonly loginId: string;
  readonly membershipId: string;
}

/** The staff member's rows, the login linked by the authoriser. */
async function staffRows(
  tx: TenantQuery,
  receipt: Receipt,
  granter: string,
  subject: string,
): Promise<Seated> {
  const { businessId } = tx;
  const [personId, actorId] = [randomUUID(), randomUUID()];
  const [loginId, membershipId] = [randomUUID(), randomUUID()];
  await tx.query('insert into public.people (business_id, id, display_name) values ($1, $2, $3)', [
    businessId,
    personId,
    receipt.display_name,
  ]);
  await tx.query(
    `insert into public.actors (business_id, id, kind, person_id, active)
     values ($1, $2, 'person', $3, true)`,
    [businessId, actorId, personId],
  );
  await confirmAddress(tx, personId, receipt.address, receipt.id);
  await tx.query(
    `insert into public.logins (business_id, id, provider, subject) values ($1, $2, 'supabase', $3)`,
    [businessId, loginId, subject],
  );
  await tx.query(
    `insert into public.person_logins (business_id, id, login_id, person_id, active, linked_by_actor_id)
     values ($1, gen_random_uuid(), $2, $3, true, $4)`,
    [businessId, loginId, personId, granter],
  );
  await tx.query(
    `insert into public.memberships (business_id, id, person_id, role_key, active)
     values ($1, $2, $3, 'member', true)`,
    [businessId, membershipId, personId],
  );
  return { personId, loginId, membershipId };
}

/** The preset's keys, one after another under the one access lock; their grant ids. */
async function staffGrants(tx: TenantQuery, personId: string, granter: string): Promise<string[]> {
  const grantIds: string[] = [];
  for (const [collection, action] of STAFF_GRANTS) {
    // oxlint-disable-next-line no-await-in-loop -- one key after another under the one access lock
    const given = await grantAccess(tx, { personId, collection, action, clientId: null }, granter);
    if (!given.ok) throw new Refusal(`the grant ${collection}:${action} was refused`);
    grantIds.push(given.value);
  }
  return grantIds;
}

/** Step 3's writes: the staff member, their access and its audit, and the receipt closed. */
export async function seat(
  tx: TenantQuery,
  receipt: Receipt,
  granter: string,
  subject: string,
): Promise<Receipt> {
  const { personId, loginId, membershipId } = await staffRows(tx, receipt, granter, subject);
  const grantIds = await staffGrants(tx, personId, granter);
  const { id } = receipt;
  await audit(tx, {
    actorId: granter,
    command: ADMIT_OPERATION,
    operationId: `${ADMIT_OPERATION}:${id}`,
    subjectRecordId: personId,
    payload: { provisionId: id, personId, loginId, membershipId, roleKey: 'member' },
  });
  await audit(tx, {
    actorId: await workerActor(tx),
    command: LOGIN_CREATE_OPERATION,
    operationId: `${LOGIN_CREATE_OPERATION}:${loginId}`,
    subjectRecordId: loginId,
    payload: { loginId, personId },
  });
  await audit(tx, {
    actorId: granter,
    command: PRESET_OPERATION,
    operationId: `${PRESET_OPERATION}:${id}`,
    subjectRecordId: personId,
    payload: { holderId: personId, preset: 'staff', grantIds },
  });
  return await advance(
    tx,
    id,
    "provider_subject = $3, person_id = $4, login_id = $5, phase = 'admitted', closed_at = clock_timestamp()",
    [subject, personId, loginId],
  );
}
