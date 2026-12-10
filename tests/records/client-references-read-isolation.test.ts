// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withMediaStore } from '../../packages/core-commands/src/index.ts';
import { serverUrl } from '../acceptance/world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { as, harness, tia, tiaToken, useClientsWorld } from '../authority/c32-clients-world.ts';
import { clientPerson, grantAtClient } from './brand-voice-world.ts';
import { freshClient, getRecord } from './client-record-world.ts';
import { PDF, referenceClient, scannedComplete, send, start } from './client-references-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);
const sign = (referenceId: string, token: string, business = 'alpha') =>
  withMediaStore(MEDIA_STORE, () => as('/reference/sign_read', { referenceId }, token, business));

async function fileForClient() {
  const clientId = await referenceClient();
  const upload = await start(clientId);
  send(upload.detail);
  expect((await scannedComplete(upload.referenceId)).status).toBe(200);
  return { clientId, referenceId: upload.referenceId };
}

test('client-references read isolation across business, client and uploader boundaries', async () => {
  const file = await fileForClient();
  const own = await clientPerson(file.clientId);
  const sibling = await clientPerson(file.clientId);
  const elsewhere = await freshClient('Other references');
  const wrongClient = await clientPerson(elsewhere.id);
  await harness.world.db.admin.execute(
    `update public.client_references set uploaded_by_person_id = $2, uploaded_by_actor_id = $3
      where id = $1`,
    [file.referenceId, own.personId, own.actorId],
  );
  expect((await as('/reference/list', { clientId: file.clientId }, own.token)).body).toMatchObject({
    references: [{ referenceId: file.referenceId }],
  });
  expect(
    (await as('/reference/list', { clientId: file.clientId }, sibling.token)).body,
  ).toMatchObject({ references: [] });
  for (const [token, business] of [
    [sibling.token, 'alpha'],
    [wrongClient.token, 'alpha'],
    [harness.world.bea.token, 'bravo'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- each boundary is exercised and checked independently
    const signed = await sign(file.referenceId, token, business);
    expect(signed.status).toBe(404);
    expect(signed.text).not.toContain('CANARY');
    expect(signed.text).not.toContain(file.referenceId);
  }
  expect((await as('/reference/list', { clientId: file.clientId }, wrongClient.token)).status).toBe(
    404,
  );
  expect((await getRecord(file.clientId, wrongClient.token)).status).toBe(404);
  expect(
    (await as('/reference/list', { clientId: file.clientId }, harness.world.bea.token, 'bravo'))
      .status,
  ).toBe(404);
  expect((await getRecord(file.clientId, harness.world.bea.token, 'bravo')).status).toBe(404);
  expect((await sign(randomUUID(), sibling.token)).status).toBe(404);
  await harness.world.db.admin.execute(
    `update public.grants set revoked_at = greatest(now(), granted_at)
      where business_id = $1 and subject_kind = 'person' and subject_id = $2`,
    [harness.world.alpha, own.personId],
  );
  expect((await as('/reference/list', { clientId: file.clientId }, own.token)).status).not.toBe(
    200,
  );
  expect((await sign(file.referenceId, own.token)).status).not.toBe(200);
});

test('a client downloads its own scanned upload through its client login', async () => {
  const file = await fileForClient();
  const own = await clientPerson(file.clientId);
  await harness.world.db.admin.execute(
    `update public.client_references set uploaded_by_person_id = $2, uploaded_by_actor_id = $3
      where id = $1`,
    [file.referenceId, own.personId, own.actorId],
  );
  const signed = await sign(file.referenceId, own.token);
  expect(signed.status).toBe(200);
  expect(new URL(String(signed.body['url'])).searchParams.get('response-content-disposition')).toBe(
    'attachment',
  );
  expect(MEDIA_STORE.send('GET', String(signed.body['url']), new Uint8Array())).toEqual({
    status: 200,
    body: PDF,
  });
});

test('a client removes its own upload while a sibling login and a read-only teammate cannot', async () => {
  const file = await fileForClient();
  const own = await clientPerson(file.clientId);
  const sibling = await clientPerson(file.clientId);
  await harness.world.db.admin.execute(
    `update public.client_references set uploaded_by_person_id = $2, uploaded_by_actor_id = $3
      where id = $1`,
    [file.referenceId, own.personId, own.actorId],
  );
  await grantAtClient(tia, file.clientId, 'questionnaire', 'read');
  const remove = (token: string) =>
    as('/reference/remove', { operationId: randomUUID(), referenceId: file.referenceId }, token);
  expect((await remove(sibling.token)).status).toBe(404);
  expect((await remove(tiaToken)).status).toBe(404);
  expect((await remove(own.token)).status).toBe(200);
  expect((await as('/reference/list', { clientId: file.clientId }, own.token)).body).toMatchObject({
    references: [],
  });
});

test('the client record count discloses no references without questionnaire read authority', async () => {
  const file = await fileForClient();
  await grantAtClient(tia, file.clientId, 'record', 'read');
  expect((await getRecord(file.clientId, tiaToken)).body).toHaveProperty('referenceCount', 0);
  await grantAtClient(tia, file.clientId, 'questionnaire', 'read');
  expect((await getRecord(file.clientId, tiaToken)).body).toHaveProperty('referenceCount', 1);
});
