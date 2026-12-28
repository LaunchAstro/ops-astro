// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Proves delegated reference data is confined to one client and requires its held AI permission and trusted provider.
import { randomUUID } from 'node:crypto';
import { connect } from '../../packages/core-records/src/tenancy/database.ts';
import { expect, it, vi } from 'vitest';
import * as referenceReading from '../../packages/core-records/src/voice/reference-reading.ts';
import { gate, hold, waitingOn } from '../support/lock-waits.ts';
import { serverUrl, call, agentPath, bearer } from '../acceptance/world.ts';
import { DELEGATION_HEADER } from '../../packages/core-wire/src/index.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { freshClient } from './client-record-world.ts';
import { as, harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import { grantAtClient } from './brand-voice-world.ts';
import { startBody } from './client-references-world.ts';
import { agentList, agentReference } from './client-references-agent-world.ts';
import { withReferenceAgentProvider } from '../../packages/core-commands/src/index.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);

test('a delegated agent lists reference notes only for its trusted allowed provider', async () => {
  const file = await agentReference();
  const answer = await agentList(file.clientId, file.credential);
  expect(answer.status).toBe(200);
  expect(answer.body).toMatchObject({
    detail: {
      clientId: file.clientId,
      references: [{ referenceId: file.referenceId, status: 'ready' }],
    },
  });
  expect(answer.text).not.toContain('X-Amz');
  expect(answer.text).not.toContain('object_key');
  expect((await agentList(file.clientId, file.credential, 'claude')).code).toBe(
    'CLIENT_MODEL_USE_OFF',
  );
});

test('off and health settings withhold all reference data and a success replay rechecks permission', async () => {
  const file = await agentReference();
  const operationId = randomUUID();
  expect((await agentList(file.clientId, file.credential, 'replay', operationId)).status).toBe(200);
  await harness.world.db.admin.execute(
    'update public.clients set model_egress = false, model_providers = array[]::text[] where id = $1',
    [file.clientId],
  );
  const off = await agentList(file.clientId, file.credential, 'replay', operationId);
  expect(off.code).toBe('CLIENT_MODEL_USE_OFF');
  expect(off.text).not.toContain(file.referenceId);
  expect(off.text).not.toContain('CANARY');
  await harness.world.db.admin.execute(
    'update public.clients set handles_health = true where id = $1',
    [file.clientId],
  );
  const health = await agentList(file.clientId, file.credential);
  expect(health.code).toBe('CLIENT_MODEL_USE_OFF');
  expect(health.text).not.toContain('CANARY');
});

test('missing server binding cannot be replaced by a provider sent in the request', async () => {
  const file = await agentReference();
  const absent = await agentList(file.clientId, file.credential, null);
  expect(absent.code).toBe('CLIENT_MODEL_USE_OFF');
  const injected = await agentList(file.clientId, file.credential, null, randomUUID(), {
    provider: 'replay',
  });
  expect(injected.status).not.toBe(200);
  expect(injected.text).not.toContain('CANARY');
});

test('a reference delegation cannot list another client or become a standing agent read', async () => {
  const first = await agentReference();
  const second = await agentReference();
  const other = await agentList(second.clientId, first.credential);
  expect(other.status).not.toBe(200);
  expect(other.text).not.toContain(second.referenceId);
  expect(other.text).not.toContain('CANARY');
  expect((await agentList(first.clientId)).status).not.toBe(200);
  const foreign = await freshClient('Foreign reference client', harness.world.bea.token, 'bravo');
  const crossBusiness = await agentList(foreign.id, first.credential);
  expect(crossBusiness.status).not.toBe(200);
  expect(crossBusiness.text).not.toContain('CANARY');
});

test('withdrawal waits for an agent already reading references to finish', async () => {
  const file = await agentReference();
  const entered = gate();
  const release = gate();
  const original = referenceReading.listReferences;
  const spy = vi.spyOn(referenceReading, 'listReferences').mockImplementation(async (...args) => {
    const result = await original(...args);
    entered.release();
    await release.promise;
    return result;
  });
  const reading = agentList(file.clientId, file.credential);
  const writer = connect(harness.world.db.appUrl);
  let withdrawal: Promise<unknown> | undefined;
  try {
    await Promise.race([
      entered.promise,
      reading.then(() => {
        throw new Error('Reader finished before the permission hold');
      }),
    ]);
    withdrawal = writer.withBusiness(harness.world.alpha, (tx) =>
      tx.query(
        'update public.clients set model_egress = false, model_providers = array[]::text[] where id = $1',
        [file.clientId],
      ),
    );
    await Promise.race([
      waitingOn(harness.world.db.admin, 'transactionid', 'public.clients'),
      withdrawal.then(() => {
        throw new Error('Withdrawal did not wait for the reader');
      }),
    ]);
  } finally {
    release.release();
    await Promise.allSettled([reading, withdrawal]);
    spy.mockRestore();
    await writer.close();
  }
  expect((await reading).status).toBe(200);
  expect((await agentList(file.clientId, file.credential)).code).toBe('CLIENT_MODEL_USE_OFF');
});

test('an agent queued behind withdrawal receives no reference data', async () => {
  const file = await agentReference();
  const held = await hold(harness.world.db.appUrl, harness.world.alpha, (tx) =>
    tx.query(
      'update public.clients set model_egress = false, model_providers = array[]::text[] where business_id = $1 and id = $2',
      [tx.businessId, file.clientId],
    ),
  );
  const reading = agentList(file.clientId, file.credential);
  try {
    await waitingOn(harness.world.db.admin, 'transactionid', 'public.clients');
  } finally {
    await held.letGo();
  }
  const answer = await reading;
  expect(answer.code).toBe('CLIENT_MODEL_USE_OFF');
  expect(answer.text).not.toContain(file.referenceId);
  expect(answer.text).not.toContain('CANARY');
});

test('an agent never receives a reusable signed reference download', async () => {
  const file = await agentReference();
  const before = MEDIA_STORE.calls.length;
  const answer = await call(
    harness.world.api,
    agentPath('alpha', '/reference/sign_read'),
    { operationId: randomUUID(), referenceId: file.referenceId },
    { ...bearer(harness.world.agent.token), [DELEGATION_HEADER]: file.credential },
  );
  expect(answer.code).toBe('DELEGATION_EXCLUDES_OPERATION');
  expect(answer.text).not.toContain('X-Amz');
  expect(MEDIA_STORE.calls).toHaveLength(before);
});

test("an agent does not inherit its delegate person's pending uploads", async () => {
  const file = await agentReference();
  await grantAtClient(harness.world.ada, file.clientId, 'questionnaire', 'write');
  const pending = await as('/reference/upload_start', startBody(file.clientId));
  expect(pending.status).toBe(200);
  const own = await as('/reference/list', { clientId: file.clientId });
  expect(own.status).toBe(200);
  expect(own.body['references']).toHaveLength(2);
  const answer = await agentList(file.clientId, file.credential);
  expect(answer.status).toBe(200);
  expect(answer.body).toMatchObject({
    detail: { references: [{ referenceId: file.referenceId, status: 'ready' }] },
  });
  expect(answer.body['detail']).toHaveProperty('references.length', 1);
});

// A standing credential has no server-bound model provider, so it never reads a client's
// references, even issued with questionnaire:read for a client whose permission allows the
// provider the runtime names.
test('a standing credential holding questionnaire:read never lists a client reference', async () => {
  const file = await agentReference();
  const issued = await as('/credential/issue', {
    operationId: randomUUID(),
    scope: [{ collection: 'questionnaire', action: 'read' }],
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    purpose: `reads client references ${randomUUID()}`,
  });
  expect(issued.code, 'the issue').toBe('ok');
  const standing = String((issued.body['detail'] as Record<string, unknown>)['credential']);
  const answer = await withReferenceAgentProvider('replay', () =>
    call(
      harness.world.api,
      agentPath('alpha', '/reference/list'),
      { operationId: randomUUID(), clientId: file.clientId },
      bearer(standing),
    ),
  );
  expect([answer.status, answer.code]).toStrictEqual([403, 'CLIENT_MODEL_USE_OFF']);
  expect(answer.text).not.toContain(file.referenceId);
  expect(answer.text).not.toContain('CANARY');
});
