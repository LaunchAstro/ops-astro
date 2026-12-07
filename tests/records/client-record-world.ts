// SPDX-License-Identifier: AGPL-3.0-only
//
// What the client record proofs (#2642) ask the C32 clients world: a client's
// record read and changed over the real application, the stored state every
// refusal must leave alone, and a delegation minted for one client's record
// for the agent cases (round register 38). The world itself is
// `tests/authority/c32-clients-world.ts`: alpha (Ada, the owner; Mia, task
// keys only; Tia, granted per case) and bravo (Bea). Every name is made up.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { mintDelegation } from '../../packages/core-records/src/authority/delegations.ts';
import { DELEGATION_HEADER } from '../../packages/core-wire/src/surface.ts';
import { agentPath, bearer, call, type Answer } from '../acceptance/world.ts';
import { as, createClient, harness, outcome } from '../authority/c32-clients-world.ts';

/** A made-up ABN that passes the ATO check digit, and one digit off it. */
export const GOOD_ABN = '12 100 000 691';
export const BAD_ABN = '12 100 000 692';

export interface FieldOnWire {
  readonly key: string;
  readonly label: string;
  readonly format: string;
  readonly value: unknown;
  readonly history?: readonly Record<string, unknown>[];
}

export interface RecordOnWire {
  readonly recordId: string;
  readonly name: string;
  readonly revision: number;
  readonly archived: boolean;
  readonly fields: readonly FieldOnWire[];
}

export const getRecord = async (
  recordId: string,
  token: string = harness.world.ada.token,
  key = 'alpha',
): Promise<Answer> => await as('/record/get', { recordId }, token, key);

/** The record as Ada reads it; the read must answer. */
export async function recordOf(recordId: string): Promise<RecordOnWire> {
  const answer = await getRecord(recordId);
  expect(outcome(answer), `record.get ${recordId}`).toEqual({ status: 200, code: 'ok' });
  return answer.body['record'] as RecordOnWire;
}

export const fieldOf = (record: RecordOnWire, key: string): FieldOnWire | undefined =>
  record.fields.find((field) => field.key === key);

export interface UpdateOptions {
  readonly token?: string;
  readonly key?: string;
  readonly operationId?: string;
}

export const update = async (
  recordId: string,
  expectedRevision: unknown,
  fields: Readonly<Record<string, unknown>>,
  options: UpdateOptions = {},
): Promise<Answer> =>
  await as(
    '/record/update',
    { operationId: options.operationId ?? randomUUID(), recordId, expectedRevision, fields },
    options.token ?? harness.world.ada.token,
    options.key ?? 'alpha',
  );

/** A fresh client of alpha's (or `key`'s), with its record's id and revision. */
export async function freshClient(
  prefix: string,
  token: string = harness.world.ada.token,
  key = 'alpha',
): Promise<{ readonly id: string; readonly revision: number }> {
  const id = await createClient(`${prefix} ${randomUUID().slice(0, 6)}`, token, key);
  const [row] = await harness.world.db.admin.execute<{ readonly revision: string }>(
    'select revision::text as revision from public.records where id = $1',
    [id],
  );
  expect(row, `the record made with client ${id}`).toBeDefined();
  return { id, revision: Number(row?.revision) };
}

/**
 * Every client, record and field change of every business, as one digest per
 * table: a refusal leaves each unchanged. The audit trail is left out, because
 * a refusal is itself audited.
 */
export const stored = async (): Promise<readonly unknown[]> =>
  await Promise.all(
    (['clients', 'records', 'record_field_changes'] as const).map(
      async (table) =>
        await harness.world.db.admin.execute(
          `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest
             from public.${table} t`,
        ),
    ),
  );

/** The field changes kept for one record, oldest first. */
export const changesOf = async (recordId: string): Promise<readonly Record<string, unknown>[]> =>
  await harness.world.db.admin.execute(
    `select field_key, old_value, new_value, revision::int as revision, actor_id::text as actor
       from public.record_field_changes where record_id = $1 order by revision, field_key`,
    [recordId],
  );

/**
 * A `record:write` delegation from Ada to the world's agent, minted for one
 * record (a client's, or a task's) under its own purpose word, so each case's
 * mint is its own live delegation. Answers the credential the agent presents.
 */
export async function delegationFor(
  recordId: string,
  purpose: string,
  delegate: { readonly personId: unknown; readonly actorId: unknown } = harness.world.ada,
): Promise<string> {
  const { world } = harness;
  return await world.db.app.withBusiness(world.alpha, async (tx) => {
    const minted = await mintDelegation(tx, {
      agentActorId: world.agent.actorId,
      delegatePersonId: String(delegate.personId),
      mintedByActorId: String(delegate.actorId),
      purpose,
      collections: ['record'],
      actions: ['write'],
      purposeScope: { kind: 'record', id: recordId },
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    if (!minted.ok) throw new Error(`mint ${purpose}: ${minted.refusal.code}`);
    return minted.value.credential;
  });
}

/** `record.update` on the agent path, under `credential`. */
export const agentUpdate = async (
  credential: string,
  recordId: string,
  expectedRevision: unknown,
  fields: Readonly<Record<string, unknown>>,
): Promise<Answer> =>
  await call(
    harness.world.api,
    agentPath('alpha', '/record/update'),
    { operationId: randomUUID(), recordId, expectedRevision, fields },
    { ...bearer(harness.world.agent.token), [DELEGATION_HEADER]: credential },
  );

/** A standing agent credential (API-2) Ada issues with `record:write` ticked; its secret. */
export async function standingCredential(): Promise<string> {
  const issued = await as('/credential/issue', {
    operationId: `crm-2642-${randomUUID()}`,
    scope: [{ collection: 'record', action: 'write' }],
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    purpose: `keeps client facts current ${randomUUID()}`,
  });
  expect(outcome(issued), 'the issue').toEqual({ status: 200, code: 'ok' });
  return String((issued.body['detail'] as Record<string, unknown>)['credential']);
}

/** `record.update` on the agent route under a standing credential, no delegation. */
export const credentialUpdate = async (
  secret: string,
  recordId: string,
  expectedRevision: unknown,
  fields: Readonly<Record<string, unknown>>,
): Promise<Answer> =>
  await call(
    harness.world.api,
    agentPath('alpha', '/record/update'),
    { operationId: randomUUID(), recordId, expectedRevision, fields },
    bearer(secret),
  );
