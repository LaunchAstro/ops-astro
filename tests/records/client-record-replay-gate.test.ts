// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A replay behind the first-client gate (#2691): a client-data write applied with the gate open, resent under its operation id once the gate shuts, is refused GATE_SHUT on the person and agent paths and writes nothing; reopened, the resend answers its stored result.
//
// #2691 (Sol S2679-3): the first-client gate stands in front of a replay as it
// stands in front of a fresh attempt. A client-data write applied while the
// gate was open, sent again under the same operation identity after the gate
// shut, is refused 409 GATE_SHUT naming the open item, and writes nothing:
// on the person path and the agent path alike. Once the gate opens again the
// same resend answers the stored result, byte for byte, because the register
// still holds it (the same body; the register keeps it as JSON, so key
// order is its own). Its own world, because the installation's mode is the
// database's. Every name is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { COMMAND_EFFECTS, classOf } from '../../packages/core-wire/src/index.ts';
import { DELEGATION_HEADER } from '../../packages/core-wire/src/surface.ts';
import { GATE_ITEMS } from '../../packages/core-commands/src/index.ts';
import { gateRecordBody } from '../acceptance/role-case-gate-bodies.ts';
import { agentPath, bearer, call, serverUrl, type Answer } from '../acceptance/world.ts';
import { as, harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { delegationFor, freshClient, stored } from './client-record-world.ts';

useClientsWorld();

/** Real data with every gate item done: the gate is open. */
async function openGate(): Promise<void> {
  const { admin } = harness.world.db;
  const items = GATE_ITEMS.map((item) => gateRecordBody(item));
  await admin.execute('update ops.installation set operator_business_id = $1', [
    harness.world.alpha,
  ]);
  await admin.execute(
    `insert into ops.gate_items (item, evidence, statement)
     select * from unnest($1::text[], $2::text[], $3::text[]) on conflict (item) do nothing`,
    [
      items.map((one) => one['item']),
      items.map((one) => one['evidence']),
      items.map((one) => one['statement'] ?? null),
    ],
  );
  await admin.execute("update ops.installation set mode = 'real'");
}

/** Phone alerts reopened: the gate is shut. */
async function shutGate(): Promise<void> {
  await harness.world.db.admin.execute("delete from ops.gate_items where item = 'phone-alerts'");
}

/** The register row and the audit trail one operation identity has left. */
async function traceOf(operationId: string): Promise<{
  readonly register: readonly unknown[];
  readonly audit: readonly (readonly [string, string | null])[];
}> {
  const { admin } = harness.world.db;
  const register = await admin.execute(
    'select command, payload_digest, outcome, result::text from operations where operation_id = $1',
    [operationId],
  );
  const audit = await admin.execute<{ readonly outcome: string; readonly code: string | null }>(
    `select outcome, refusal_code as code from audit_events
      where operation_id = $1 order by business_id, seq`,
    [operationId],
  );
  return { register, audit: audit.map((row) => [row.outcome, row.code] as const) };
}

/**
 * Apply `send` with the gate open, shut the gate and send it again, then open
 * the gate and send it a third time. Answers the three answers, the stored
 * state around the shut resend, and the trail each step left.
 */
async function replayAcrossTheGate(operationId: string, send: () => Promise<Answer>) {
  await openGate();
  const first = await send();
  expect(outcome(first), 'applied with the gate open').toEqual({ status: 200, code: 'ok' });
  const applied = await traceOf(operationId);
  await shutGate();
  const before = await stored();
  const shut = await send();
  const after = await stored();
  const refused = await traceOf(operationId);
  await openGate();
  const reopened = await send();
  return { first, applied, before, shut, after, refused, reopened };
}

/** What a replay must show across the gate, whichever path sent it. */
function expectGatedReplay(who: string, run: Awaited<ReturnType<typeof replayAcrossTheGate>>) {
  const { first, applied, before, shut, after, refused, reopened } = run;
  expect(outcome(shut), `${who}: the resend with the gate shut`).toEqual({
    status: 409,
    code: 'GATE_SHUT',
  });
  expect(shut.body['names'], who).toEqual(['phone-alerts']);
  // Nothing of the stored result goes out with the refusal.
  expect(shut.body['recordId'], who).toBeUndefined();
  expect(shut.body['detail'], who).toBeUndefined();
  // Writes nothing: no client, record or field change, and the register row
  // still holds the applied result, so the operation is not re-answered.
  expect(after, who).toEqual(before);
  expect(refused.register, who).toEqual(applied.register);
  // Audited as a fresh refused attempt is: one refused event, GATE_SHUT.
  expect(refused.audit, who).toEqual([...applied.audit, ['refused', 'GATE_SHUT']]);
  // The gate open again, the same resend answers the stored result.
  expect(outcome(reopened), `${who}: the resend with the gate open again`).toEqual({
    status: 200,
    code: 'ok',
  });
  expect(reopened.body, who).toEqual(first.body);
}

describe.skipIf(serverUrl === undefined)('a replay behind the first-client gate', () => {
  it('a person resending an applied record.update after the gate shuts is refused GATE_SHUT and nothing is written', async () => {
    expect(classOf(COMMAND_EFFECTS['record.update'])).toBe('client-data');
    const client = await freshClient('Replay Gate Clinic');
    const operationId = `gate-replay-person-${randomUUID()}`;
    const body = {
      operationId,
      recordId: client.id,
      expectedRevision: client.revision,
      fields: { tier: 'Gold' },
    };
    const run = await replayAcrossTheGate(
      operationId,
      async () => await as('/record/update', body),
    );
    expectGatedReplay('person', run);
  });

  it('an agent resending an applied record.update inside its delegation after the gate shuts is refused GATE_SHUT and nothing is written', async () => {
    const client = await freshClient('Replay Gate Agent Clinic');
    const credential = await delegationFor(client.id, 'client_facts_replay_gated');
    const operationId = `gate-replay-agent-${randomUUID()}`;
    const body = {
      operationId,
      recordId: client.id,
      expectedRevision: client.revision,
      fields: { tier: 'Silver' },
    };
    const send = async () =>
      await call(harness.world.api, agentPath('alpha', '/record/update'), body, {
        ...bearer(harness.world.agent.token),
        [DELEGATION_HEADER]: credential,
      });
    expectGatedReplay('agent', await replayAcrossTheGate(operationId, send));
  });

  it('a person resending an applied client.create after the gate shuts is refused GATE_SHUT and nothing is written', async () => {
    expect(classOf(COMMAND_EFFECTS['client.create'])).toBe('client-data');
    const operationId = `gate-replay-create-${randomUUID()}`;
    const body = { operationId, name: `Replay Gate Create ${randomUUID().slice(0, 6)}` };
    const run = await replayAcrossTheGate(
      operationId,
      async () => await as('/client/create', body),
    );
    expectGatedReplay('person create', run);
  });
});
