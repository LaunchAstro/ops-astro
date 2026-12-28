// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Changes installation readiness to prove client withdrawal remains possible while enabling is refused.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { GATE_ITEMS } from '../../packages/core-commands/src/index.ts';
import { gateRecordBody } from '../acceptance/role-case-gate-bodies.ts';
import { grantTo } from '../commands/fixture.ts';
import { asLogin } from './c39-c-world.ts';
import {
  assessCloudProviders,
  c,
  choose,
  clientWithLogin,
  codeOf,
  noDatabase,
  permission,
  useClientLoginWorld,
  w,
} from './client-ai-permission-world.ts';

async function healthRefusal(): Promise<void> {
  const at = await clientWithLogin();
  await assessCloudProviders();
  expect(
    codeOf(
      await asLogin(c.admin, at.business, 'client.set_privacy', {
        clientId: at.clientId,
        modelEgress: false,
        providers: [],
        handlesHealth: true,
        noAgentEdits: true,
      }),
    ),
  ).toBe('applied');
  const operationId = randomUUID();
  expect(codeOf(await choose(at, true, { operationId }))).toBe('CLIENT_HANDLES_HEALTH');
  expect(codeOf(await choose(at, true, { operationId }))).toBe('CLIENT_HANDLES_HEALTH');
  expect(codeOf(await choose(at, false))).toBe('applied');
  expect(await permission(at, at.login)).toMatchObject({
    permission: {
      modelEgress: false,
      providers: [],
      handlesHealth: true,
      noAgentEdits: true,
      requests: [
        expect.objectContaining({ enabled: false, outcome: 'applied' }),
        expect.objectContaining({ enabled: true, outcome: 'CLIENT_HANDLES_HEALTH' }),
      ],
    },
  });
}

async function archivedWithdrawal(): Promise<void> {
  const at = await clientWithLogin();
  await w.db.app.withBusiness(at.business, async (tx) => {
    await grantTo(tx, c.admin, 'manage', undefined, false, 'record');
  });
  await assessCloudProviders();
  expect(codeOf(await choose(at, true))).toBe('applied');
  expect(
    codeOf(
      await asLogin(c.admin, at.business, 'client.archive', {
        clientId: at.clientId,
      }),
    ),
  ).toBe('applied');
  expect(codeOf(await choose(at, false))).toBe('applied');
  expect(codeOf(await choose(at, true))).toBe('CLIENT_ARCHIVED');
  expect(await permission(at, at.login)).toMatchObject({
    permission: {
      archived: true,
      modelEgress: false,
      providers: [],
    },
  });
}

async function shutGate(): Promise<void> {
  const items = GATE_ITEMS.map((item) => gateRecordBody(item));
  await w.db.admin.execute('update ops.installation set operator_business_id = $1', [w.alpha]);
  await w.db.admin.execute(
    `insert into ops.gate_items (item, evidence, statement)
     select * from unnest($1::text[], $2::text[], $3::text[]) on conflict (item) do nothing`,
    [
      items.map((one) => one['item']),
      items.map((one) => one['evidence']),
      items.map((one) => one['statement'] ?? null),
    ],
  );
  await w.db.admin.execute("update ops.installation set mode = 'real'");
  await w.db.admin.execute("delete from ops.gate_items where item = 'phone-alerts'");
}

async function shutGateWithdrawal(): Promise<void> {
  const at = await clientWithLogin();
  await assessCloudProviders();
  expect(codeOf(await choose(at, true))).toBe('applied');
  await shutGate();
  const operationId = randomUUID();
  expect(codeOf(await choose(at, true))).toBe('GATE_SHUT');
  expect(codeOf(await choose(at, false, { operationId }))).toBe('applied');
  expect(codeOf(await choose(at, false, { operationId }))).toBe('applied');
  expect(codeOf(await choose(at, true))).toBe('GATE_SHUT');
  expect(await permission(at, at.login)).toMatchObject({
    permission: {
      modelEgress: false,
      providers: [],
    },
  });
}

describe.skipIf(noDatabase)('AI permission stopping conditions', () => {
  useClientLoginWorld();
  it(
    'retains a health refusal, replays it once and preserves the other privacy settings',
    healthRefusal,
  );
  it('allows withdrawal from an archived client but refuses enabling it', archivedWithdrawal);
  it(
    'a shut readiness gate permits only withdrawal, including its lost-response replay',
    shutGateWithdrawal,
  );
});
