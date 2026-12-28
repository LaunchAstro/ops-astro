// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Docs grant revocation uses grantable access management and refuses missing, narrow or expired authority without retiring work.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { agentWorld, codeOf, type AgentWorld } from './agent-fixture.ts';
import { grantTo, WHOLE_BUSINESS } from './fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { expectGrantableFixtures } from '../support/grantable-fixtures.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';

let world: AgentWorld;
const live = it.skipIf(databaseUrlFromEnvironment() === undefined);
beforeAll(async () => {
  if (databaseUrlFromEnvironment() === undefined) return;
  world = await agentWorld('grant_docs', `grant-docs-${randomUUID().slice(0, 8)}`);
}, 180_000);
afterAll(async () => {
  await world?.drop();
});

async function setup(missing?: 'read' | 'write' | 'manage', action: 'read' | 'write' = 'read') {
  const owner = await world.decider(`owner_${randomUUID()}`);
  const manager = await world.decider(`manager_${randomUUID()}`);
  let target = '';
  const grants: Record<string, string> = {};
  await world.db.app.withBusiness(world.business, async (tx) => {
    const read = await grantTo(tx, owner, 'read', WHOLE_BUSINESS, false, 'docs');
    const write = await grantTo(tx, owner, 'write', WHOLE_BUSINESS, false, 'docs');
    target = action === 'read' ? read : write;
    await grantTo(tx, manager, 'manage');
    if (missing !== action) {
      grants[action] = await grantTo(tx, manager, action, WHOLE_BUSINESS, false, 'docs');
    }
    if (missing !== 'manage') {
      grants['manage'] = await grantTo(tx, manager, 'manage', WHOLE_BUSINESS, false, 'access');
    }
  });
  const picked = await world.pickUp(owner, 'Work under a revocable Docs grant');
  return { manager, grants, target, picked };
}

async function revoked(grantId: string) {
  const [row] = await world.db.admin.execute<{ revoked: boolean }>(
    'select revoked_at is not null as revoked from public.grants where id = $1',
    [grantId],
  );
  return row?.revoked;
}

live('revokes a Docs grant using business access management and the granted action', async () => {
  const { manager, target } = await setup();
  const operationId = randomUUID();
  const result = await world.asPerson(manager, {
    command: 'grant.revoke',
    operationId,
    grantId: target,
  });
  expect(codeOf(result)).toBe('not-a-refusal');
  expect(await revoked(target)).toBe(true);
  expect(await world.auditFor(operationId)).toEqual([{ outcome: 'applied', code: null }]);
});

live.each(['read', 'manage'] as const)(
  'refuses a Docs grant revoke without %s',
  async (missing) => {
    const { manager, target } = await setup(missing);
    const operationId = randomUUID();
    const result = await world.asPerson(manager, {
      command: 'grant.revoke',
      operationId,
      grantId: target,
    });
    expect(codeOf(result)).toBe('SCOPE_NOT_GRANTED');
    expect(await revoked(target)).toBe(false);
    expect(await world.auditFor(operationId)).toEqual([
      { outcome: 'refused', code: 'SCOPE_NOT_GRANTED' },
    ]);
  },
);

live('refuses task-scoped access management for a Docs grant revoke', async () => {
  const { manager, target, picked } = await setup('manage');
  await world.db.app.withBusiness(world.business, async (tx) => {
    await grantTo(tx, manager, 'manage', { kind: 'record', id: picked.taskId }, false, 'access');
  });
  const result = await world.asPerson(manager, {
    command: 'grant.revoke',
    operationId: randomUUID(),
    grantId: target,
  });
  expect(codeOf(result)).toBe('SCOPE_NOT_GRANTED');
  expect(await revoked(target)).toBe(false);
});

live.each(['write', 'manage'] as const)(
  'refuses a Docs grant revoke when %s expires during its task lock wait',
  async (lost) => {
    // Write grants carry the dependent work whose task lock revocation must take.
    const { manager, grants, target, picked } = await setup(undefined, 'write');
    const held = await hold(world.db.appUrl, world.business, async (tx) => {
      await tx.query(
        'select id from public.records where business_id = $1 and id = $2 for update',
        [world.business, picked.taskId],
      );
    });
    const operationId = randomUUID();
    let answer: ReturnType<AgentWorld['asPerson']> | undefined;
    try {
      answer = world.asPerson(manager, { command: 'grant.revoke', operationId, grantId: target });
      await waitingOn(world.db.admin, 'transactionid', 'from public.records');
      await world.db.admin.execute(
        'update public.grants set expires_at = clock_timestamp() where id = $1',
        [grants[lost]],
      );
    } finally {
      await held.letGo();
    }
    const result = await answer;
    if (result === undefined) throw new Error('No revocation started');
    expect(codeOf(result)).toBe('SCOPE_NOT_GRANTED');
    expect(await revoked(target)).toBe(false);
    expect(await world.auditFor(operationId)).toEqual([
      { outcome: 'refused', code: 'SCOPE_NOT_GRANTED' },
    ]);
    const next = await world.asAgent(
      { command: 'task.read', operationId: randomUUID(), recordId: picked.taskId },
      picked.credential,
    );
    expect(codeOf(next)).toBe('not-a-refusal');
  },
  30_000,
);

live('every grant held by the Docs grant revocation fixtures is grantable', async () => {
  await expectGrantableFixtures(world.db.admin);
});
