// SPDX-License-Identifier: AGPL-3.0-only
//
// What the delegation path's suite calls it with (20261223100500_delegation_path,
// #3697), and the insert the application role may no longer make. Not a suite.

import { randomBytes, randomUUID } from 'node:crypto';
import { racer, type Schedules } from '../runtime/schedules-harness.ts';
import { asOwner } from '../support/as-owner.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { asApp } from './lease-guard-support.ts';

export const MINT = `select public.mint_delegation($1, $2, $3, $4, $5, $6::text[], $7::text[], $8,
                                                  $9, $10, $11::timestamptz, $12) as outcome`;
export const RENEW = 'select public.renew_delegation($1, $2) as renewed';
/** The insert the mint made before the path. */
export const DIRECT = `insert into public.delegations
  (id, agent_actor_id, delegate_person_id, minted_by_actor_id, purpose, collections, actions,
   purpose_scope_id, credential_hash, credential_key_id, expires_at, parent_delegation_id,
   business_id, purpose_scope_kind, credential_scheme)
  values ($1, $2, $3, $4, $5, $6::text[], $7::text[], $8, $9, $10, $11, $12,
          public.app_business_id(), 'record', 'hmac-sha256-v1')`;

export interface Asked {
  readonly id?: string;
  readonly agent: string;
  readonly person: string;
  readonly minter: string;
  readonly task: string;
  readonly purpose?: string;
  readonly collections?: readonly string[];
  readonly actions?: readonly string[];
  readonly ends?: Date;
  readonly parent?: string;
}

/** A launch of this task names itself so (`launchPurpose`). */
export const launchOf = (taskId: string): string => `launch_${taskId.replaceAll('-', '')}`;

export const soon = (seconds: number): Date => new Date(Date.now() + seconds * 1000);

export const parameters = (asked: Asked): readonly unknown[] => [
  asked.id ?? randomUUID(),
  asked.agent,
  asked.person,
  asked.minter,
  asked.purpose ?? `path_${randomUUID().replaceAll('-', '')}`,
  asked.collections ?? ['task'],
  asked.actions ?? ['read', 'write'],
  asked.task,
  randomBytes(32).toString('hex'),
  'test/path@1',
  asked.ends ?? soon(3600),
  asked.parent ?? null,
];

/** One mint as the application role, rolled back: the path's answer, or the database's refusal. */
export async function mint(
  s: Schedules,
  asked: Asked,
  business: string = s.business,
): Promise<string> {
  const answer = await asApp(s, business, MINT, parameters(asked));
  return answer.accepted ? String(answer.rows[0]?.['outcome']) : `${answer.code} ${answer.message}`;
}

/** One mint as the application role, kept. */
export async function mintKept(s: Schedules, asked: Asked): Promise<string> {
  const values = parameters(asked);
  const outcome = await s.db.app.withBusiness(s.business, async (tx) => {
    const [row] = await tx.query<{ readonly outcome: string }>(MINT, values);
    return row?.outcome;
  });
  if (outcome !== 'minted') throw new Error(`the mint answered ${String(outcome)}`);
  return String(values[0]);
}

/**
 * One mint as the application role, kept, that waits inside its insert: the insert's foreign key
 * locks the person's row, which is held until `during`, if any, has committed.
 */
export async function mintThroughAWait(
  s: Schedules,
  asked: Asked,
  during?: () => Promise<void>,
): Promise<string | undefined> {
  const held = await hold(s.db.appUrl, s.business, async (tx) => {
    await asOwner(tx, 'select id from public.people where id = $1 for update', [asked.person]);
  });
  const database = racer(s);
  try {
    const minting = database.withBusiness(
      s.business,
      async (tx) => await tx.query<{ readonly outcome: string }>(MINT, parameters(asked)),
    );
    await waitingOn(s.db.admin, 'transactionid', 'mint_delegation');
    await during?.();
    await held.letGo();
    return (await minting)[0]?.outcome;
  } finally {
    await held.letGo();
    await database.close();
  }
}

/** The delegations stored under a purpose, as the owner reads them. */
export async function rowsFor(s: Schedules, purpose: string): Promise<readonly unknown[]> {
  return await s.db.admin.execute(
    `select id, delegate_person_id as person, actions,
            (revoked_at is null and settled_at is null and expires_at > now()) as live
       from public.delegations where purpose = $1`,
    [purpose],
  );
}

export async function expiryOf(s: Schedules, delegationId: string): Promise<string> {
  const [row] = await s.db.admin.execute<{ readonly at: string }>(
    'select expires_at::text as at from public.delegations where id = $1',
    [delegationId],
  );
  return String(row?.at);
}
