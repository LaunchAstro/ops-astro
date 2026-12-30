// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { readOwnedReferences } from '../../packages/core-records/src/voice/references.ts';
import { agentPath, bearer, call, serverUrl } from '../acceptance/world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import {
  as,
  createClient,
  harness,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { seedForeignReference } from '../acceptance/reference-bodies.ts';
import { tokenFor } from '../acceptance/cast.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import { annotate, referenceClient, rows, start, startBody } from './client-references-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);

async function grantee(
  businessId: string,
  clientId: string,
): Promise<Member & { readonly token: string }> {
  const who = await enrol(harness.world.db.app, businessId, 'Reference reader');
  await harness.world.db.app.withBusiness(businessId, (tx) =>
    grantTo(tx, who, 'write', { kind: 'party', id: clientId }, false, 'questionnaire'),
  );
  return { ...who, token: await tokenFor(who.presented.subject) };
}

test('two businesses with one client grant each and a second grantee at the same client remain isolated', async () => {
  const clientA = await referenceClient();
  const uploadA = await start(clientA);
  const { world } = harness;
  const clientB = await createClient('Granted foreign client', world.bea.token, 'bravo');
  const personB = await grantee(world.bravo, clientB);
  const uploadedB = await as('/reference/upload_start', startBody(clientB), personB.token, 'bravo');
  expect(uploadedB.status).toBe(200);
  const referenceB = String((uploadedB.body['detail'] as Record<string, unknown>)['referenceId']);
  const secondA = await grantee(world.alpha, clientA);
  const before = MEDIA_STORE.calls.length;
  const bodies = [
    as('/reference/upload_parts', { operationId: randomUUID(), referenceId: referenceB }, tiaToken),
    as(
      '/reference/upload_parts',
      { operationId: randomUUID(), referenceId: uploadA.referenceId },
      personB.token,
      'bravo',
    ),
    as(
      '/reference/upload_parts',
      { operationId: randomUUID(), referenceId: uploadA.referenceId },
      secondA.token,
    ),
    annotate(uploadA.referenceId, 'likes', 'Must remain private', secondA.token),
  ];
  const answers = await Promise.all(bodies);
  expect(answers.map((answer) => answer.status)).toEqual([403, 403, 403, 403]);
  expect(MEDIA_STORE.calls.length).toBe(before);
  expect(await rows(clientA, secondA.personId)).toEqual([]);
  expect((await rows(clientA))[0]?.likes).toBe('');
});

test('a same-client grantee cannot distinguish another uploader’s reference from an invented id', async () => {
  const clientId = await referenceClient();
  const upload = await start(clientId);
  const other = await grantee(harness.world.alpha, clientId);
  const borrowed = await as(
    '/reference/upload_parts',
    { operationId: randomUUID(), referenceId: upload.referenceId },
    other.token,
  );
  const invented = await as(
    '/reference/upload_parts',
    { operationId: randomUUID(), referenceId: randomUUID() },
    other.token,
  );
  expect(borrowed.status).toBe(invented.status);
  expect(borrowed.text).toBe(invented.text);
});

test('refuses foreign and fabricated client and reference ids byte for byte, without storage calls', async () => {
  const { world } = harness;
  const foreignClient = await createClient('Other business references', world.bea.token, 'bravo');
  const foreign = await seedForeignReference(world.db.admin, world.bravo, foreignClient, world.bea);
  for (const name of ['upload_start', 'upload_parts', 'upload_complete', 'annotate'] as const) {
    const before = MEDIA_STORE.calls.length;
    const body = (id: string) =>
      name === 'upload_start'
        ? startBody(id)
        : {
            operationId: randomUUID(),
            referenceId: id,
            ...(name === 'annotate' ? { field: 'likes', value: 'A private note' } : {}),
          };
    // oxlint-disable-next-line no-await-in-loop -- compare each refusal with the unchanged store before the next command
    const real = await as(
      `/reference/${name}`,
      body(name === 'upload_start' ? foreignClient : foreign),
    );
    // oxlint-disable-next-line no-await-in-loop -- compare each refusal with the unchanged store before the next command
    const invented = await as(`/reference/${name}`, body(randomUUID()));
    expect(real.code).toBe('NOT_FOUND');
    expect(real.status).toBe(invented.status);
    expect(real.text).toBe(invented.text);
    expect(MEDIA_STORE.calls.length).toBe(before);
  }
  const read = await world.db.app.withBusiness(world.alpha, (tx) =>
    readOwnedReferences(tx, foreignClient, String(world.bea.personId)),
  );
  expect(read).toEqual([]);
});

test('keeps a reference private from a second person at the same client, a wrong client and an agent', async () => {
  const clientId = await referenceClient();
  const upload = await start(clientId);
  const other = await createClient('Same business different client');
  expect((await as('/reference/upload_start', startBody(other), tiaToken)).code).toBe(
    'SCOPE_NOT_GRANTED',
  );
  expect(
    (await as('/reference/upload_start', startBody(clientId), harness.world.mia.token)).code,
  ).toBe('SCOPE_NOT_GRANTED');
  const before = MEDIA_STORE.calls.length;
  for (const name of ['upload_parts', 'upload_complete', 'annotate'] as const) {
    const body = {
      operationId: randomUUID(),
      referenceId: upload.referenceId,
      ...(name === 'annotate' ? { field: 'likes', value: 'Do not save this' } : {}),
    };
    // oxlint-disable-next-line no-await-in-loop -- compare each refusal with the unchanged store before the next command
    const answer = await as(`/reference/${name}`, body);
    // oxlint-disable-next-line no-await-in-loop -- compare each refusal with the unchanged store before the next command
    const fabricated = await as(`/reference/${name}`, {
      ...body,
      operationId: randomUUID(),
      referenceId: randomUUID(),
    });
    expect(answer.code).toBe('NOT_FOUND');
    expect(answer.text).toBe(fabricated.text);
    // oxlint-disable-next-line no-await-in-loop -- compare each refusal with the unchanged store before the next command
    const agent = await call(
      harness.world.api,
      agentPath('alpha', `/reference/${name}`),
      body,
      bearer(harness.world.agent.token),
    );
    expect(agent.code).toBe('DELEGATION_EXCLUDES_OPERATION');
  }
  expect(MEDIA_STORE.calls.length).toBe(before);
  expect(await rows(clientId, String(harness.world.ada.personId))).toEqual([]);
  expect((await rows(clientId))[0]?.likes).toBe('');
});

test('a teammate with no grant and an agent are each refused every write by one exact code', async () => {
  const clientId = await referenceClient();
  const { referenceId } = await start(clientId);
  const { world } = harness;
  const before = MEDIA_STORE.calls.length;
  const bodies = {
    upload_start: () => startBody(clientId),
    upload_parts: () => ({ operationId: randomUUID(), referenceId }),
    upload_complete: () => ({ operationId: randomUUID(), referenceId }),
    annotate: () => ({ operationId: randomUUID(), referenceId, field: 'likes', value: 'No' }),
  };
  for (const [name, body] of Object.entries(bodies)) {
    const path = `/reference/${name}`;
    // oxlint-disable-next-line no-await-in-loop -- one command at a time against one store
    expect((await as(path, body(), world.mia.token)).code).toBe('SCOPE_NOT_GRANTED');
    // oxlint-disable-next-line no-await-in-loop -- one command at a time against one store
    const agent = await call(
      world.api,
      agentPath('alpha', path),
      body(),
      bearer(world.agent.token),
    );
    expect(agent.code).toBe('DELEGATION_EXCLUDES_OPERATION');
  }
  expect(MEDIA_STORE.calls.length).toBe(before);
});

test('keeps file names and note values out of responses, errors, audit rows and command receipts', async () => {
  const logs: unknown[][] = [];
  const spies = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')];
  for (const spy of spies)
    spy.mockImplementation((...args) => {
      logs.push(args);
    });
  try {
    const clientId = await referenceClient();
    const upload = await start(clientId);
    const privateNote = 'CANARY-reference-note-never-logged';
    const saved = await annotate(upload.referenceId, 'likes', privateNote);
    const refused = await annotate(upload.referenceId, privateNote, privateNote);
    const denied = await annotate(
      upload.referenceId,
      'likes',
      privateNote,
      harness.world.ada.token,
    );
    const evidence = await harness.world.db.admin
      .execute(`select row_to_json(o)::text as row from public.operations o
      union all select row_to_json(a)::text from public.audit_events a`);
    const visible = JSON.stringify([
      logs,
      upload.detail,
      saved.body,
      refused.body,
      denied.body,
      evidence,
    ]);
    expect(visible).not.toContain(privateNote);
    expect(visible).not.toContain('CANARY-private-reference.pdf');
    expect((await rows(clientId, tia.personId))[0]?.likes).toBe(privateNote);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});
