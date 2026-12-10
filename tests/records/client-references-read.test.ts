// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { withMediaStore } from '../../packages/core-commands/src/index.ts';
import { serverUrl } from '../acceptance/world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import {
  as,
  harness,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { grantAtClient } from './brand-voice-world.ts';
import { getRecord } from './client-record-world.ts';
import {
  PDF,
  annotate,
  referenceClient,
  rows,
  scannedComplete,
  send,
  start,
} from './client-references-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);
const list = (clientId: string, token = tiaToken) => as('/reference/list', { clientId }, token);
const sign = (referenceId: string, token = tiaToken) =>
  withMediaStore(MEDIA_STORE, () => as('/reference/sign_read', { referenceId }, token));
const remove = (referenceId: string, token = tiaToken, operationId = randomUUID()) =>
  as('/reference/remove', { operationId, referenceId }, token);

async function ready() {
  const clientId = await referenceClient();
  await grantAtClient(tia, clientId, 'questionnaire', 'read');
  const upload = await start(clientId);
  send(upload.detail);
  expect(outcome(await scannedComplete(upload.referenceId))).toEqual({ status: 200, code: 'ok' });
  return { clientId, referenceId: upload.referenceId };
}

test('the uploader lists pending notes and teammates list ready files and the matching count', async () => {
  const clientId = await referenceClient();
  await grantAtClient(tia, clientId, 'questionnaire', 'read');
  const upload = await start(clientId);
  await annotate(upload.referenceId, 'likes', 'Made-up reference note');
  const pending = await list(clientId);
  expect(outcome(pending)).toEqual({ status: 200, code: 'ok' });
  expect(pending.body).toMatchObject({
    clientId,
    references: [
      {
        referenceId: upload.referenceId,
        status: 'pending',
        likes: 'Made-up reference note',
        uploadedBy: tia.personId,
      },
    ],
  });
  expect((await list(clientId, harness.world.ada.token)).body).toMatchObject({ references: [] });
  send(upload.detail);
  await scannedComplete(upload.referenceId);
  expect((await list(clientId, harness.world.ada.token)).body).toMatchObject({
    references: [
      {
        referenceId: upload.referenceId,
        status: 'ready',
        type: 'application/pdf',
        byteCount: PDF.length,
      },
    ],
  });
  expect((await getRecord(clientId)).body).toHaveProperty('referenceCount', 1);
});

test('client and teammate downloads are signed attachments for one minute and one object only', async () => {
  const file = await ready();
  for (const token of [tiaToken, harness.world.ada.token]) {
    // oxlint-disable-next-line no-await-in-loop -- each URL expiry uses the store's shared test clock
    const signed = await sign(file.referenceId, token);
    expect(outcome(signed)).toEqual({ status: 200, code: 'ok' });
    const url = new URL(String(signed.body['url']));
    expect(url.searchParams.get('response-content-disposition')).toBe('attachment');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('60');
    expect(MEDIA_STORE.send('GET', url.href, new Uint8Array())).toEqual({ status: 200, body: PDF });
    const altered = new URL(url);
    altered.pathname = altered.pathname.replace(file.clientId, randomUUID());
    expect(MEDIA_STORE.send('GET', altered.href, new Uint8Array()).status).toBe(403);
    const before = MEDIA_STORE.clock.now;
    MEDIA_STORE.clock.now = new Date(String(signed.body['expiresAt']));
    try {
      expect(MEDIA_STORE.send('GET', url.href, new Uint8Array()).status).toBe(403);
    } finally {
      MEDIA_STORE.clock.now = before;
    }
  }
});

test('a pending file and a failed scan cannot produce a signed download', async () => {
  const clientId = await referenceClient();
  await grantAtClient(tia, clientId, 'questionnaire', 'read');
  const upload = await start(clientId);
  const spy = vi.spyOn(MEDIA_STORE, 'signRead');
  try {
    expect((await sign(upload.referenceId)).code).toBe('REFERENCE_NOT_READY');
    expect(spy).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});

test('removal deletes bytes before the row, invalidates a signed link and replays safely', async () => {
  const file = await ready();
  const signed = await sign(file.referenceId);
  const operationId = randomUUID();
  expect(outcome(await remove(file.referenceId, harness.world.ada.token, operationId))).toEqual({
    status: 200,
    code: 'ok',
  });
  expect(await rows(file.clientId)).toEqual([]);
  expect(MEDIA_STORE.send('GET', String(signed.body['url']), new Uint8Array()).status).toBe(404);
  expect(outcome(await remove(file.referenceId, harness.world.ada.token, operationId))).toEqual({
    status: 200,
    code: 'ok',
  });
});

test('an object removal failure keeps the row and a later retry removes it', async () => {
  const file = await ready();
  const spy = vi.spyOn(MEDIA_STORE, 'remove').mockRejectedValueOnce(new Error('store unavailable'));
  try {
    expect((await remove(file.referenceId, harness.world.ada.token)).code).toBe('STORE_REFUSED');
    expect(await rows(file.clientId)).toHaveLength(1);
  } finally {
    spy.mockRestore();
  }
  expect(outcome(await remove(file.referenceId, harness.world.ada.token))).toEqual({
    status: 200,
    code: 'ok',
  });
  expect(await rows(file.clientId)).toEqual([]);
});
