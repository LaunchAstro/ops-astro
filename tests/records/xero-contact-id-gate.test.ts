// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Xero contact id behind the first-client gate (#2643): with the gate shut on a real-data installation a billing:manage holder is refused GATE_SHUT naming the open item, a clear too, an agent is refused, and nothing is written; a set applied with the gate open and resent under its operation identity after the gate shuts is refused 409 GATE_SHUT and writes nothing (#2691, S2679-3).
//
// #2643: the first-client gate stands in front of a client's Xero ContactID.
// `record.set_external_id` writes a client's row, so the catalogue classes it
// `client-data`; on an installation holding real data with a gate item open,
// a person holding `billing:manage` is refused GATE_SHUT naming the open
// item, an agent is refused too, and nothing is written. A replay is no way
// round it (#2691, Sol S2679-3): a set applied while the gate was open, sent
// again under its operation identity after the gate shut, is refused the
// same way and writes nothing; the gate open again, the resend answers the
// stored result. Its own world, because the installation's mode is the
// database's. Every name is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { COMMAND_EFFECTS, classOf } from '../../packages/core-wire/src/index.ts';
import { GATE_ITEMS } from '../../packages/core-commands/src/index.ts';
import { gateRecordBody } from '../acceptance/role-case-gate-bodies.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { delegationFor, freshClient } from './client-record-world.ts';
import {
  agentSetXero,
  contactId,
  idChangesOf,
  setXero,
  storedIds,
} from './xero-contact-id-world.ts';

useClientsWorld();

const ok = { status: 200, code: 'ok' };

/** Real data with every item done: the gate is open. */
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

/** Real data with every item done, then phone alerts reopened. */
async function shutGateOnPhoneAlerts(): Promise<void> {
  await openGate();
  await shutGate();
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

describe.skipIf(serverUrl === undefined)('a Xero contact id behind the first-client gate', () => {
  it('with the gate shut, a billing:manage holder is refused GATE_SHUT, an agent is refused, and nothing is written', async () => {
    expect(classOf(COMMAND_EFFECTS['record.set_external_id'])).toBe('client-data');
    const client = await freshClient('Gated Xero Clinic');
    const credential = await delegationFor(client.id, 'xero_gated');
    await shutGateOnPhoneAlerts();
    const before = await storedIds();
    const byPerson = await setXero(client.id, contactId());
    expect(outcome(byPerson).code).toBe('GATE_SHUT');
    expect(byPerson.body['names']).toEqual(['phone-alerts']);
    const cleared = await setXero(client.id, null);
    expect(outcome(cleared).code).toBe('GATE_SHUT');
    const byAgent = await agentSetXero(credential, client.id, contactId());
    expect(outcome(byAgent).status).toBe(403);
    expect(await storedIds()).toEqual(before);
  });

  it('a record.set_external_id applied with the gate open and resent after it shuts is refused 409 GATE_SHUT and writes nothing', async () => {
    await openGate();
    const client = await freshClient('Replayed Xero Clinic');
    const operationId = `xero-gate-replay-${randomUUID()}`;
    const sourceId = contactId();
    const send = async () => await setXero(client.id, sourceId, { operationId });
    const first = await send();
    expect(outcome(first), 'applied with the gate open').toEqual(ok);
    const applied = await traceOf(operationId);
    const ids = await storedIds();
    const changes = await idChangesOf(client.id);
    expect(changes).toHaveLength(1);
    await shutGate();
    const shut = await send();
    expect(outcome(shut)).toEqual({ status: 409, code: 'GATE_SHUT' });
    expect(shut.body['names']).toEqual(['phone-alerts']);
    expect(shut.body['changed']).toBeUndefined();
    expect(await storedIds()).toEqual(ids);
    expect(await idChangesOf(client.id)).toEqual(changes);
    const refused = await traceOf(operationId);
    expect(refused.register).toEqual(applied.register);
    expect(refused.audit).toEqual([...applied.audit, ['refused', 'GATE_SHUT']]);
    await openGate();
    const reopened = await send();
    expect(outcome(reopened), 'the resend with the gate open again').toEqual(ok);
    expect(reopened.body).toEqual(first.body);
    expect(await idChangesOf(client.id)).toEqual(changes);
  });
});
