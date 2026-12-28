// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Refreshes expired signed URLs on start and resume retries while keeping URLs out of durable operation receipts.
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import {
  as,
  detailOf,
  harness,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { PDF, referenceClient, rows, send, start } from './client-references-world.ts';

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
