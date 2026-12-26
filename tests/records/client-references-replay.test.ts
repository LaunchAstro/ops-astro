// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import {
  as,
  detailOf,
  harness,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import {
  PDF,
  referenceClient,
  rows,
  scannedComplete,
  send,
  start,
  startBody,
} from './client-references-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);

test('renews expired start URLs without opening another upload and never keeps a signed URL in a receipt', async () => {
  const clientId = await referenceClient();
  const upload = await start(clientId);
  const old = (upload.detail['parts'] as { url: string }[])[0]!.url;
  const before = MEDIA_STORE.calls.filter((name) => name === 'open').length;
  const now = MEDIA_STORE.clock.now;
  try {
    MEDIA_STORE.clock.now = new Date(now.getTime() + 301_000);
    expect(MEDIA_STORE.send('PUT', old, PDF).status).toBe(403);
    const replay = await as('/reference/upload_start', upload.body, tiaToken);
    expect(replay.code).toBe('ok');
    expect(detailOf(replay)['referenceId']).toBe(upload.referenceId);
    expect((detailOf(replay)['parts'] as { url: string }[])[0]!.url).not.toBe(old);
    send(detailOf(replay));
    expect(MEDIA_STORE.calls.filter((name) => name === 'open').length).toBe(before);
    expect(await rows(clientId)).toHaveLength(1);
    const receipts = await harness.world.db.admin.execute(
      'select result from public.operations where operation_id = $1',
      [upload.body.operationId],
    );
    const kept = JSON.stringify(receipts);
    expect(kept).not.toContain('X-Amz');
    expect(kept).not.toContain('CANARY-private-reference');
    expect(kept).not.toContain('parts');
  } finally {
    MEDIA_STORE.clock.now = now;
  }
});

test('refuses a start or resume sent again once the store has lost the upload, and signs nothing', async () => {
  const clientId = await referenceClient();
  // The store completes the upload, then its object goes for a wrong digest: the row stays pending.
  const body = { ...startBody(clientId), digest: `sha256:${'0'.repeat(64)}` };
  const started = await as('/reference/upload_start', body, tiaToken);
  const { referenceId } = detailOf(started);
  const resume = { operationId: randomUUID(), referenceId };
  expect((await as('/reference/upload_parts', resume, tiaToken)).code).toBe('ok');
  send(detailOf(started));
  expect((await scannedComplete(String(referenceId))).code).toBe('UPLOAD_MISMATCH');
  expect((await rows(clientId))[0]?.status).toBe('pending');

  const calls = MEDIA_STORE.calls.length;
  for (const [path, sent] of [
    ['/reference/upload_start', body],
    ['/reference/upload_parts', resume],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one replay, then the next, against one call list
    const replay = await as(path, sent, tiaToken);
    expect(replay.code).toBe('UPLOAD_GONE');
    expect(replay.text).not.toContain('X-Amz');
  }
  expect(MEDIA_STORE.calls.slice(calls)).toEqual(['listParts', 'listParts']);
});

test('a store that does not answer refuses a start sent again without calling the upload lost', async () => {
  const upload = await start(await referenceClient());
  const spy = vi
    .spyOn(MEDIA_STORE, 'listParts')
    .mockResolvedValueOnce({ refused: 'STORE_UNAVAILABLE' });
  try {
    expect((await as('/reference/upload_start', upload.body, tiaToken)).code).toBe('STORE_REFUSED');
  } finally {
    spy.mockRestore();
  }
  // Its operation is not spent: asked again, it signs the same upload.
  const replay = await as('/reference/upload_start', upload.body, tiaToken);
  expect(detailOf(replay)['referenceId']).toBe(upload.referenceId);
});

test('resumes a partial upload with held parts and fresh links, including replay of the resume operation', async () => {
  const clientId = await referenceClient();
  const bytes = new TextEncoder().encode(`%PDF-1.7\n${'a'.repeat(150)}\n%%EOF`);
  const upload = await start(clientId, bytes);
  const first = (upload.detail['parts'] as { url: string }[])[0]!;
  expect(MEDIA_STORE.send('PUT', first.url, bytes.slice(0, 64)).status).toBe(200);
  const body = { operationId: randomUUID(), referenceId: upload.referenceId };
  const resumed = await as('/reference/upload_parts', body, tiaToken);
  expect(resumed.code).toBe('ok');
  expect(detailOf(resumed)['held']).toEqual([{ partNumber: 1, byteCount: 64 }]);
  expect(detailOf(resumed)['signed']).toHaveLength(3);
  const receipts = await harness.world.db.admin.execute(
    'select result from public.operations where operation_id = $1',
    [body.operationId],
  );
  expect(JSON.stringify(receipts)).not.toContain('X-Amz');
  const now = MEDIA_STORE.clock.now;
  try {
    MEDIA_STORE.clock.now = new Date(now.getTime() + 301_000);
    const replay = await as('/reference/upload_parts', body, tiaToken);
    expect(replay.code).toBe('ok');
    expect(detailOf(replay)['held']).toEqual([{ partNumber: 1, byteCount: 64 }]);
    expect(detailOf(replay)['signed']).not.toEqual(detailOf(resumed)['signed']);
  } finally {
    MEDIA_STORE.clock.now = now;
  }
});
