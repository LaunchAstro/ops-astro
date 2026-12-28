// SPDX-License-Identifier: AGPL-3.0-only
//
// What the suites of the named owner's way back share (#4075): an owner with
// a verified factor whom the installation names, the recovery login's two
// calls, and readers of what became of a request. Every name is made up.

import { randomBytes } from 'node:crypto';
import { settleFactorResets } from '../../packages/core-commands/src/index.ts';
import {
  ownerResetKey,
  type AdminConnection,
  type OwnerResetKey,
} from '../../packages/core-records/src/index.ts';
import { harness } from './c58-end-access-world.ts';
import { factorFake, memberWithFactor, type Enrolled } from './c59-factor-reset-world.ts';

export const ROLE = 'ops_astro_owner_recovery';

/** The key the act is handed here; the worker's own process reads its own from its settings. */
const KEY_BYTES = randomBytes(32);
export const KEY: OwnerResetKey = ownerResetKey('made-up/owner-reset', KEY_BYTES);
export const KEY_SETTINGS: Readonly<
  Record<'OWNER_RESET_AUDIT_KEY_ID' | 'OWNER_RESET_AUDIT_KEY', string>
> = {
  OWNER_RESET_AUDIT_KEY_ID: KEY.keyId,
  OWNER_RESET_AUDIT_KEY: KEY_BYTES.toString('base64url'),
};

const admin = (): AdminConnection => harness.world.db.admin;

/** `text` as the recovery role, committed. */
export async function asRecovery<T>(text: string): Promise<readonly T[]> {
  return await admin().transaction(async (execute) => {
    await execute(`set local role ${ROLE}`);
    return (await execute(text)) as readonly T[];
  });
}

export const ask = async (): Promise<string> =>
  (await asRecovery<{ said: string }>('select ops.ask_owner_recovery() as said'))[0]?.said ?? '';

export const state = async (): Promise<readonly [refusal: string | null, last: string]> => {
  const [row] = await asRecovery<{ refusal: string | null; last: string }>(
    'select refusal, last from ops.owner_recovery_state()',
  );
  return [row?.refusal ?? null, row?.last ?? ''];
};

/** Everything asked and done so far moved back by `by`, past the request's own guard. */
export async function age(by: string): Promise<void> {
  await admin().transaction(async (execute) => {
    await execute('alter table ops.owner_recovery_requests disable trigger user');
    await execute(`update ops.owner_recovery_requests set asked_at = asked_at - interval '${by}'`);
    await execute('alter table ops.owner_recovery_requests enable trigger user');
    await execute(
      `update public.factor_resets set reset_at = reset_at - interval '${by}'
        where recovery_request_id is not null`,
    );
  });
}

export async function nameOwner(personId: string, subject: string): Promise<void> {
  await admin().execute('delete from ops.owner_recovery');
  await admin().execute(
    `insert into ops.owner_recovery (business_id, person_id, login_id)
     select l.business_id, $2::uuid, l.id from public.logins l
      where l.business_id = $1::uuid and l.subject = $3`,
    [harness.world.alpha, personId, subject],
  );
}

/** What the state function says of a mail to the named owner. */
export const mailSaid = async (): Promise<string> =>
  (await asRecovery<{ mail: string }>('select mail from ops.owner_recovery_state()'))[0]?.mail ??
  '';

/** Whether the endings worker, by its own word, would carry a reset out. */
export const workerSaid = async (): Promise<string> =>
  (await asRecovery<{ worker: string }>('select worker from ops.owner_recovery_state()'))[0]
    ?.worker ?? '';

export const setRole = async (personId: string, role: string): Promise<void> => {
  await admin().execute('update public.memberships set role_key = $2 where person_id = $1', [
    personId,
    role,
  ]);
};

/** A fresh owner of alpha with a verified factor, named; whatever ran before is settled and two days old. */
export async function namedOwner(name: string): Promise<Enrolled> {
  await providerRemoves();
  await age('2 days');
  const owner = await memberWithFactor(name);
  await setRole(owner.person.personId, 'owner');
  await nameOwner(owner.person.personId, owner.person.presented.subject);
  return owner;
}

/** The provider's step of every owed reset of alpha, taken by a stand-in that agrees. */
export async function providerRemoves(): Promise<readonly string[]> {
  const { calls, provider } = factorFake();
  await settleFactorResets(harness.world.db.app, harness.world.alpha, provider, {
    claimSeconds: 0,
  });
  return calls.map((call) => call.factorId);
}

export const query = async <T>(
  text: string,
  values: readonly unknown[] = [],
): Promise<readonly T[]> => await admin().execute<T & Record<string, unknown>>(text, [...values]);

export const factorStatus = async (owner: Enrolled): Promise<string | undefined> =>
  (
    await query<{ status: string }>(
      'select status from public.second_factors where provider_factor_id = $1',
      [owner.factorId],
    )
  )[0]?.status;
