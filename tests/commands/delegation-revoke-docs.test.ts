// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Revocation checks the effective delegation ceiling, requires every business-wide Docs permission, and refuses foreign or stale authority without retiring work.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { agentWorld, codeOf, type AgentWorld } from './agent-fixture.ts';
import { enrol, grantTo, installSpine, WHOLE_BUSINESS } from './fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { insertBusiness } from '../identity/fixture.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { expectGrantableFixtures } from '../support/grantable-fixtures.ts';
import type { BusinessId } from '../../packages/core-records/src/tenancy/database.ts';

let world: AgentWorld;
const live = it.skipIf(databaseUrlFromEnvironment() === undefined);
beforeAll(async () => {
  if (databaseUrlFromEnvironment() === undefined) return;
  world = await agentWorld('revoke_docs', `revoke-docs-${randomUUID().slice(0, 8)}`);
}, 180_000);
afterAll(async () => {
  await world?.drop();
});

async function setup(missing?: 'read' | 'write' | 'manage') {
  const owner = await world.decider(`owner_${randomUUID()}`);
  const manager = await world.decider(`manager_${randomUUID()}`);
  const docs: Record<string, string> = {};
  await world.db.app.withBusiness(world.business, async (tx) => {
    await grantTo(tx, manager, 'manage');
    if (missing !== 'manage') {
      docs['manage'] = await grantTo(tx, manager, 'manage', WHOLE_BUSINESS, false, 'access');
    }
    for (const action of ['read', 'write'] as const) {
      // eslint-disable-next-line no-await-in-loop -- grant each actual Docs permission
      await grantTo(tx, owner, action, WHOLE_BUSINESS, false, 'docs');
      if (action !== missing) {
        // eslint-disable-next-line no-await-in-loop -- grant on the same transaction
        docs[action] = await grantTo(tx, manager, action, WHOLE_BUSINESS, false, 'docs');
      }
    }
  });
  const picked = await world.pickUp(owner, 'Work with task and Docs authority');
  const delegationId = String(picked.detail['delegationId']);
  const [row] = await world.db.admin.execute<{ collections: string[]; actions: string[] }>(
    'select collections, actions from public.delegations where id = $1',
    [delegationId],
  );
  expect(row?.collections).toContain('docs');
  expect(row?.actions).toContain('comment');
  return { manager, docs, picked, delegationId };
}

async function revoked(delegationId: string) {
  const [row] = await world.db.admin.execute<{ revoked: boolean }>(
    'select revoked_at is not null as revoked from public.delegations where id = $1',
    [delegationId],
  );
  return row?.revoked;
}

live(
  'revokes task and Docs permissions with access management and only grantable keys',
  async () => {
    const { manager, picked, delegationId } = await setup();
    const operationId = randomUUID();
    const answer = await world.asPerson(manager, {
      command: 'delegation.revoke',
      operationId,
      delegationId,
    });
    expect(codeOf(answer)).toBe('not-a-refusal');
    expect(await revoked(delegationId)).toBe(true);
    expect(await world.auditFor(operationId)).toEqual([{ outcome: 'applied', code: null }]);
    const next = await world.asAgent(
      { command: 'task.read', operationId: randomUUID(), recordId: picked.taskId },
      picked.credential,
    );
    expect(codeOf(next)).toBe('DELEGATION_NOT_LIVE');
  },
);

live.each(['read', 'write', 'manage'] as const)(
  'refuses revocation without effective %s authority and leaves the delegation live',
  async (missing) => {
    const { manager, picked, delegationId } = await setup(missing);
    const operationId = randomUUID();
    const answer = await world.asPerson(manager, {
      command: 'delegation.revoke',
      operationId,
      delegationId,
    });
    expect(codeOf(answer)).toBe('SCOPE_NOT_GRANTED');
    expect(await revoked(delegationId)).toBe(false);
    expect(await world.auditFor(operationId)).toEqual([
      { outcome: 'refused', code: 'SCOPE_NOT_GRANTED' },
    ]);
    const next = await world.asAgent(
      { command: 'task.read', operationId: randomUUID(), recordId: picked.taskId },
      picked.credential,
    );
    expect(codeOf(next)).toBe('not-a-refusal');
  },
);

live.each(['write', 'manage'] as const)(
  'refuses effective %s authority lost during the task lock wait and rolls revocation back',
  async (lost) => {
    const { manager, docs, picked, delegationId } = await setup();
    const work = async () =>
      await world.db.admin.execute(
        `select to_jsonb(l) as lease, to_jsonb(r) as run, to_jsonb(a) as attempt
      from public.leases l join public.planned_runs r on r.id = l.run_id
      left join public.attempts a on a.lease_id = l.id where l.delegation_id = $1`,
        [delegationId],
      );
    const before = await work();
    const held = await hold(world.db.appUrl, world.business, async (tx) => {
      await tx.query(
        'select id from public.records where business_id = $1 and id = $2 for update',
        [world.business, picked.taskId],
      );
    });
    const operationId = randomUUID();
    let answer: ReturnType<AgentWorld['asPerson']> | undefined;
    try {
      answer = world.asPerson(manager, {
        command: 'delegation.revoke',
        operationId,
        delegationId,
      });
      await waitingOn(world.db.admin, 'transactionid', 'from public.records');
      await world.db.admin.execute(
        'update public.grants set expires_at = clock_timestamp() where id = $1',
        [docs[lost]],
      );
    } finally {
      await held.letGo();
    }
    const result = await answer;
    if (result === undefined) throw new Error('No revocation started');
    expect(codeOf(result)).toBe('SCOPE_NOT_GRANTED');
    expect(await work()).toEqual(before);
    expect(await revoked(delegationId)).toBe(false);
    // A last-check refusal releases its operation identity after rolling the act back.
    const audit = await world.db.admin.execute(
      `select outcome, refusal_code as code, operation_id from public.audit_events
      where business_id = $1 and actor_id = $2 and command = 'delegation.revoke'`,
      [world.business, manager.actorId],
    );
    expect(audit).toEqual([{ outcome: 'refused', code: 'SCOPE_NOT_GRANTED', operation_id: null }]);
  },
  30_000,
);

live('does not find or revoke another business’s task and Docs delegation', async () => {
  const { delegationId } = await setup();
  const otherBusiness = (await insertBusiness(
    world.db.app,
    `other-${randomUUID().slice(0, 8)}`,
  )) as BusinessId;
  await installSpine(world.db.app, otherBusiness);
  const other = await enrol(world.db.app, otherBusiness, 'other_manager');
  await world.db.app.withBusiness(otherBusiness, async (tx) => {
    await grantTo(tx, other, 'manage');
  });
  const answer = await executeCommand(world.db.app, otherBusiness, other.presented, 'api', {
    command: 'delegation.revoke',
    operationId: randomUUID(),
    delegationId,
  });
  expect(codeOf(answer)).toBe('NOT_FOUND');
  expect(JSON.stringify(answer)).not.toContain(delegationId);
  expect(await revoked(delegationId)).toBe(false);
});

live('refuses a manager whose Docs grants cover only the purpose task', async () => {
  const { manager, docs, picked, delegationId } = await setup();
  await world.db.admin.execute(
    'update public.grants set revoked_at = clock_timestamp() where id = any($1::uuid[])',
    [[docs['read'], docs['write']]],
  );
  await world.db.app.withBusiness(world.business, async (tx) => {
    for (const action of ['read', 'write'] as const) {
      // eslint-disable-next-line no-await-in-loop
      await grantTo(tx, manager, action, { kind: 'record', id: picked.taskId }, false, 'docs');
    }
  });
  const operationId = randomUUID();
  const answer = await world.asPerson(manager, {
    command: 'delegation.revoke',
    operationId,
    delegationId,
  });
  expect(codeOf(answer)).toBe('SCOPE_NOT_GRANTED');
  expect(await revoked(delegationId)).toBe(false);
  expect(await world.auditFor(operationId)).toEqual([
    { outcome: 'refused', code: 'SCOPE_NOT_GRANTED' },
  ]);
});

live('refuses a legacy collection whose actions all fall outside its ceiling', async () => {
  const { manager, delegationId: source } = await setup();
  const delegationId = randomUUID();
  await world.db.admin.execute(
    `insert into public.delegations
    (business_id, id, agent_actor_id, delegate_person_id, minted_by_actor_id, purpose,
     collections, actions, purpose_scope_kind, purpose_scope_id, credential_hash, expires_at,
     credential_scheme, credential_key_id)
    select business_id, $2, agent_actor_id, delegate_person_id, minted_by_actor_id, $3,
      array['docs'], array['comment'], purpose_scope_kind, purpose_scope_id, credential_hash,
      expires_at, credential_scheme, credential_key_id
      from public.delegations where id = $1`,
    [source, delegationId, `legacy_${randomUUID().replaceAll('-', '')}`],
  );
  const operationId = randomUUID();
  const answer = await world.asPerson(manager, {
    command: 'delegation.revoke',
    operationId,
    delegationId,
  });
  expect(codeOf(answer)).toBe('SCOPE_NOT_GRANTED');
  expect(await revoked(delegationId)).toBe(false);
  expect(await world.auditFor(operationId)).toEqual([
    { outcome: 'refused', code: 'SCOPE_NOT_GRANTED' },
  ]);
});

live('refuses access management that covers only the purpose task', async () => {
  const { manager, docs, picked, delegationId } = await setup();
  await world.db.admin.execute(
    'update public.grants set revoked_at = clock_timestamp() where id = $1',
    [docs['manage']],
  );
  await world.db.app.withBusiness(world.business, async (tx) => {
    await grantTo(tx, manager, 'manage', { kind: 'record', id: picked.taskId }, false, 'access');
  });
  const operationId = randomUUID();
  const answer = await world.asPerson(manager, {
    command: 'delegation.revoke',
    operationId,
    delegationId,
  });
  expect(codeOf(answer)).toBe('SCOPE_NOT_GRANTED');
  expect(await revoked(delegationId)).toBe(false);
  expect(await world.auditFor(operationId)).toEqual([
    { outcome: 'refused', code: 'SCOPE_NOT_GRANTED' },
  ]);
});

live('every grant held by these fixtures is in the grantable catalogue', async () => {
  await expectGrantableFixtures(world.db.admin);
});
