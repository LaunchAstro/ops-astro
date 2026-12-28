// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: credential replays keep business, issuer and scope boundaries and withhold forbidden keys

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it as vitestIt } from 'vitest';
import { replayIssue } from '../../packages/core-commands/src/commands/credential-write.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { lockAccess, resolveLogin } from '../../packages/core-records/src/index.ts';
import { revokeGrant } from '../../packages/core-records/src/authority/grants.ts';
import { createWorld, serverUrl, type World } from '../acceptance/world.ts';
import { enrol, grantTo } from '../commands/fixture.ts';
import { codeOf, detailOf, issueAs, issueBody, issuerIn } from './agent-credential-issuer.ts';

const it = serverUrl === undefined ? vitestIt.skip : vitestIt;
let world: World;
beforeAll(async () => {
  if (serverUrl !== undefined) world = await createWorld('credential_replay_boundaries');
}, 120_000);
afterAll(async () => {
  await world?.close();
});

it.each(['business', 'person'] as const)(
  'a credential replay in another %s returns its stored null secret',
  async (boundary) => {
    const issuer = await issuerIn(world);
    const first = await issueAs(world, issuer, issueBody());
    if (isCommandRefusal(first)) throw new Error(first.code);
    const business = boundary === 'business' ? world.bravo : world.alpha;
    const stranger = await enrol(world.db.app, business, `stranger-${randomUUID()}`);
    const stored = { ...first, detail: { ...first.detail, credential: null } };
    const answer = await world.db.app.withBusiness(business, async (tx) => {
      await lockAccess(tx);
      const session = await resolveLogin(tx, stranger.presented);
      if ('refused' in session) throw new Error(session.code);
      return await replayIssue(tx, session, stored);
    });
    expect(answer === stored).toBe(true);
    expect(detailOf(answer)['credential'] === null).toBe(true);
  },
);

it('a record-scoped grant cannot replace a lost business-wide key on replay', async () => {
  const issuer = await issuerIn(world);
  const body = issueBody();
  const first = await issueAs(world, issuer, body);
  if (isCommandRefusal(first)) throw new Error(first.code);
  const task = await executeCommand(world.db.app, world.alpha, issuer.presented, 'api', {
    command: 'task.create',
    operationId: randomUUID(),
    fields: { title: 'Scoped credential fixture' },
  });
  if (isCommandRefusal(task) || task.recordId === null) throw new Error('task fixture refused');
  await world.db.app.withBusiness(world.alpha, async (tx) => {
    await revokeGrant(tx, issuer.grants['task:write'] ?? '');
    await grantTo(tx, issuer, 'write', { kind: 'record', id: task.recordId });
  });
  const before = await world.db.admin.execute(
    'select result from public.operations where business_id = $1 and operation_id = $2',
    [world.alpha, body['operationId']],
  );
  const answer = await issueAs(world, issuer, body);
  expect(codeOf(answer)).toBe('CREDENTIAL_SCOPE_WIDENS');
  const after = await world.db.admin.execute(
    'select result from public.operations where business_id = $1 and operation_id = $2',
    [world.alpha, body['operationId']],
  );
  expect(after).toEqual(before);
  const audit = await world.db.admin.execute(
    'select * from public.audit_events where business_id = $1 and operation_id = $2',
    [world.alpha, body['operationId']],
  );
  const secret = String(first.detail['credential']);
  expect(JSON.stringify({ answer, after, audit }).includes(secret)).toBe(false);
});

it.each(['operations:read', 'credential:write', 'billing:read'])(
  'a legacy credential carrying %s never releases its secret again',
  async (key) => {
    const issuer = await issuerIn(world);
    const body = issueBody();
    const first = await issueAs(world, issuer, body);
    if (isCommandRefusal(first)) throw new Error(first.code);
    // Plant historical bytes on this disposable database, without changing the normal write path.
    await world.db.admin.transaction(async (execute) => {
      await execute("set local session_replication_role = 'replica'");
      await execute(
        'update public.agent_credentials set scope = array[$1] where business_id = $2 and id = $3',
        [key, world.alpha, first.detail['credentialId']],
      );
    });
    const answer = await issueAs(world, issuer, body);
    expect(codeOf(answer)).toBe(
      key === 'billing:read' ? 'CREDENTIAL_MONEY_KEY_EXCLUDED' : 'CREDENTIAL_ACTION_EXCLUDED',
    );
    expect(JSON.stringify(answer).includes(String(first.detail['credential']))).toBe(false);
  },
);
