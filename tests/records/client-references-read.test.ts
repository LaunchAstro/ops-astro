// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import {
  as,
  harness,
  outcome,
  revoke,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { grantAtClient } from './brand-voice-world.ts';
import { grantTo } from '../commands/fixture.ts';
import { getRecord } from './client-record-world.ts';
import {
  PDF,
  complete,
  annotate,
  referenceClient,
  rows,
  scan,
  scannedComplete,
  send,
  start,
} from './client-references-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);
const list = (clientId: string, token = tiaToken) => as('/reference/list', { clientId }, token);
const sign = (referenceId: string, token = tiaToken) =>
  as('/reference/sign_read', { referenceId }, token);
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

test('teammate downloads are signed attachments for one minute and one object only', async () => {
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

test.each(['virus', 'unreadable', 'mismatch'] as const)(
  'a pending file, a waiting one and one refused as %s give no download, and a teammate is told of none',
  async (reason) => {
    const clientId = await referenceClient();
    await grantAtClient(tia, clientId, 'questionnaire', 'read');
    const upload = await start(clientId);
    const spy = vi.spyOn(MEDIA_STORE, 'signRead');
    // A teammate's list shows none of these files, so an id alone says no more than a made-up one.
    const invented = await sign(randomUUID(), harness.world.ada.token);
    expect(outcome(invented)).toEqual({ status: 404, code: 'NOT_FOUND' });
    const withheld = async (status: string) => {
      expect((await rows(clientId))[0]?.status).toBe(status);
      expect((await sign(upload.referenceId)).code).toBe('REFERENCE_NOT_READY');
      const teammate = await sign(upload.referenceId, harness.world.ada.token);
      expect([teammate.status, teammate.body]).toEqual([invented.status, invented.body]);
      expect(spy).not.toHaveBeenCalled();
    };
    try {
      await withheld('pending');
      send(upload.detail);
      expect((await complete(upload.referenceId)).code).toBe('ok');
      await withheld('waiting');
      await scan(upload.referenceId, reason);
      await withheld('refused');
    } finally {
      spy.mockRestore();
    }
    expect((await list(clientId)).body).toMatchObject({
      references: [{ status: 'refused', refusal: reason }],
    });
  },
);

test('removal deletes bytes and the row, invalidates a signed link and replays safely', async () => {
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
  const spy = vi
    .spyOn(MEDIA_STORE, 'remove')
    .mockRejectedValueOnce(new Error('PRIVATE_STORE_CANARY'));
  try {
    const answer = await remove(file.referenceId, harness.world.ada.token);
    expect(answer.code).toBe('STORE_REFUSED');
    expect(answer.text).not.toContain('PRIVATE_STORE_CANARY');
    expect(answer.text).toContain('Removal could not be confirmed.');
    expect(await rows(file.clientId)).toMatchObject([
      { referenceId: file.referenceId, status: 'removing' },
    ]);
  } finally {
    spy.mockRestore();
  }
  expect(outcome(await remove(file.referenceId, harness.world.ada.token))).toEqual({
    status: 200,
    code: 'ok',
  });
  expect(await rows(file.clientId)).toEqual([]);
});

test('a removal receipt is withheld after the teammate loses its manage grant', async () => {
  const file = await ready();
  const grantId = await harness.world.db.app.withBusiness(harness.world.alpha, (tx) =>
    grantTo(tx, tia, 'manage', { kind: 'party', id: file.clientId }, false, 'questionnaire'),
  );
  const operationId = randomUUID();
  expect((await remove(file.referenceId, tiaToken, operationId)).status).toBe(200);
  expect((await remove(file.referenceId, tiaToken, operationId)).status).toBe(200);
  expect((await revoke(grantId)).status).toBe(200);
  const before = MEDIA_STORE.calls.length;
  const replay = await remove(file.referenceId, tiaToken, operationId);
  expect(replay.status).not.toBe(200);
  expect(replay.text).not.toContain(file.referenceId);
  expect(MEDIA_STORE.calls).toHaveLength(before);
});

test('pending removal aborts the multipart upload before removing the row', async () => {
  const clientId = await referenceClient();
  const upload = await start(clientId);
  const part = (upload.detail['parts'] as readonly { url: string }[])[0];
  if (part === undefined) throw new Error('Expected an upload part');
  const before = MEDIA_STORE.calls.length;
  expect((await remove(upload.referenceId, harness.world.ada.token)).status).toBe(200);
  expect(MEDIA_STORE.calls.slice(before)).toEqual(['abort', 'remove']);
  expect(await rows(clientId)).toEqual([]);
  expect(MEDIA_STORE.send('PUT', part.url, PDF).status).toBe(404);
});

test('a failed multipart abort keeps the row and does not attempt object removal', async () => {
  const clientId = await referenceClient();
  const upload = await start(clientId);
  const abort = vi
    .spyOn(MEDIA_STORE, 'abort')
    .mockRejectedValueOnce(new Error('PRIVATE_ABORT_CANARY'));
  const erase = vi.spyOn(MEDIA_STORE, 'remove');
  try {
    const answer = await remove(upload.referenceId, harness.world.ada.token);
    expect(answer.code).toBe('STORE_REFUSED');
    expect(answer.text).not.toContain('PRIVATE_ABORT_CANARY');
    expect(erase).not.toHaveBeenCalled();
    expect(await rows(clientId)).toHaveLength(1);
  } finally {
    abort.mockRestore();
    erase.mockRestore();
  }
  expect((await remove(upload.referenceId, harness.world.ada.token)).status).toBe(200);
  expect(await rows(clientId)).toEqual([]);
});

test.each(['disposition', 'lifetime'] as const)(
  'the storage response must preserve the requested %s',
  async (changed) => {
    const file = await ready();
    const original = MEDIA_STORE.signRead.bind(MEDIA_STORE);
    const spy = vi
      .spyOn(MEDIA_STORE, 'signRead')
      .mockImplementationOnce(
        async (key, life, deadline, disposition, tag) =>
          await original(
            key,
            changed === 'lifetime' ? 3600 : life,
            deadline,
            changed === 'disposition' ? undefined : disposition,
            tag,
          ),
      );
    try {
      const signed = await sign(file.referenceId);
      expect(signed.code).toBe('STORE_REFUSED');
      expect(signed.text).not.toContain('X-Amz');
      expect(signed.text).not.toContain('CANARY');
    } finally {
      spy.mockRestore();
    }
  },
);
