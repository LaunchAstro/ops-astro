// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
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

async function shutGateWithdrawal(): Promise<void> {
  const at = await clientWithLogin();
  await assessCloudProviders();
  expect(codeOf(await choose(at, true))).toBe('applied');
  await w.db.admin.execute("update ops.installation set mode = 'real'");
  try {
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
  } finally {
    await w.db.admin.execute("update ops.installation set mode = 'made-up'");
  }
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
