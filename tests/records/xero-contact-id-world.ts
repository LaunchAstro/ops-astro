// SPDX-License-Identifier: AGPL-3.0-only
//
// What the Xero contact id proofs (#2643) ask the C32 clients world: a
// client's Xero ContactID set, read back on its record and kept with its old
// and new id; the stored state every refusal must leave alone; and callers
// holding `billing:manage` where each case needs it. The world itself is
// `tests/authority/c32-clients-world.ts` (alpha: Ada the owner, Mia with task
// keys only, Tia granted per case; bravo: Bea), its client records
// `client-record-world.ts`'s. Every name and every ContactID is made up.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { DELEGATION_HEADER } from '../../packages/core-wire/src/surface.ts';
import type { Scope } from '../../packages/core-records/src/index.ts';
import { tokenFor } from '../acceptance/cast.ts';
import { agentPath, bearer, call, type Answer } from '../acceptance/world.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import { as, harness, outcome } from '../authority/c32-clients-world.ts';
import { getRecord } from './client-record-world.ts';

/** A made-up ContactID: Xero's shape, 8-4-4-4-12 hexadecimal digits. */
export const contactId = (): string => randomUUID();

export interface ExternalIdOnWire {
  readonly system: string;
  readonly sourceId: string;
  readonly verified: boolean;
  readonly setAt: string;
}

export interface SetOptions {
  readonly token?: string;
  readonly key?: string;
  readonly operationId?: string;
  readonly sourceSystem?: unknown;
}

/** `record.set_external_id` on the person path; a null `sourceId` clears it. */
export const setXero = async (
  recordId: string,
  sourceId: unknown,
  options: SetOptions = {},
): Promise<Answer> =>
  await as(
    '/record/set_external_id',
    {
      operationId: options.operationId ?? randomUUID(),
      recordId,
      sourceSystem: options.sourceSystem ?? 'xero',
      sourceId,
    },
    options.token ?? harness.world.ada.token,
    options.key ?? 'alpha',
  );

/** `record.set_external_id` on the agent path, under `credential`. */
export const agentSetXero = async (
  credential: string,
  recordId: string,
  sourceId: string,
): Promise<Answer> =>
  await call(
    harness.world.api,
    agentPath('alpha', '/record/set_external_id'),
    { operationId: randomUUID(), recordId, sourceSystem: 'xero', sourceId },
    { ...bearer(harness.world.agent.token), [DELEGATION_HEADER]: credential },
  );

/** The record's external ids as `record.get` answers them to `token`; the read must answer. */
export async function xeroOf(
  recordId: string,
  token: string = harness.world.ada.token,
  key = 'alpha',
): Promise<readonly ExternalIdOnWire[]> {
  const answer = await getRecord(recordId, token, key);
  expect(outcome(answer), `record.get ${recordId}`).toEqual({ status: 200, code: 'ok' });
  const record = answer.body['record'] as { readonly externalIds: readonly ExternalIdOnWire[] };
  return record.externalIds;
}

/** Every external id and kept change of every business, one digest per table. */
export const storedIds = async (): Promise<readonly unknown[]> =>
  await Promise.all(
    (['record_external_ids', 'record_external_id_changes', 'clients'] as const).map(
      async (table) =>
        await harness.world.db.admin.execute(
          `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest
             from public.${table} t`,
        ),
    ),
  );

/** The changes kept for one record, oldest first. */
export const idChangesOf = async (
  recordId: string,
): Promise<readonly { from: string | null; to: string | null; actor: string; op: string }[]> =>
  await harness.world.db.admin.execute(
    `select old_source_id as "from", new_source_id as "to",
            changed_by_actor_id::text as actor, operation_id::text as op
       from public.record_external_id_changes
      where record_id = $1 order by changed_at, id`,
    [recordId],
  );

/** The applied audit events of `record.set_external_id` on one record. */
export const auditedSets = async (recordId: string): Promise<readonly { actor: string }[]> =>
  await harness.world.db.admin.execute(
    `select actor_id::text as actor from public.audit_events
      where command = 'record.set_external_id' and subject_record_id = $1
        and outcome = 'applied' order by seq`,
    [recordId],
  );

/**
 * A fresh person of `businessId` holding `billing:manage` at `scope` (one
 * grant), signed in with the second factor just now (C59's money step-up), or
 * with `secondFactor` false by the password alone, never having enrolled one.
 * Answers the member and its token.
 */
export async function billingHolder(
  businessId: string,
  name: string,
  scope: Scope,
  secondFactor = true,
): Promise<{ readonly member: Member; readonly token: string }> {
  const { app } = harness.world.db;
  const member = await enrol(app, businessId, `${name}_${randomUUID().slice(0, 6)}`, {
    secondFactor,
  });
  await app.withBusiness(businessId, async (tx) => {
    await grantTo(tx, member, 'manage', scope, false, 'billing');
  });
  return { member, token: await tokenFor(member.presented.subject, { secondFactor }) };
}

/** `scope` at one client: the party scope a client's own grants name. */
export const atClient = (clientId: string): Scope => ({ kind: 'party', id: clientId });
