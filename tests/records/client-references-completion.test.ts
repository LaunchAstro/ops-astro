// SPDX-License-Identifier: AGPL-3.0-only
//
// The finish of a reference's upload (#2735, #4004): a whole file waits to be checked, whoever
// asks again hears where it stands, and nothing but the scanner's verdict opens it. What the store
// joined and lost the answer for is `client-references-lost-finish`.
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import {
  as,
  detailOf,
  harness,
  outcome,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import {
  annotate,
  complete,
  PDF,
  referenceClient,
  rows,
  scan,
  scannedComplete,
  send,
  start,
  startBody,
} from './client-references-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);

test('leaves a whole file waiting until the scanner says it is clean, and saves each note independently', async () => {
  const clientId = await referenceClient();
  const upload = await start(clientId);
  send(upload.detail);
  const finished = await complete(upload.referenceId);
  expect(outcome(finished)).toEqual({ status: 200, code: 'ok' });
  expect(detailOf(finished)).toEqual({ referenceId: upload.referenceId, status: 'waiting' });
  expect((await rows(clientId))[0]?.status).toBe('waiting');
  expect((await annotate(upload.referenceId, 'likes', 'CANARY-private-liked-words')).code).toBe(
    'ok',
  );
  expect((await annotate(upload.referenceId, 'kind', 'writing')).code).toBe('ok');
  // Asking again changes nothing and asks the store nothing.
  const before = MEDIA_STORE.calls.length;
  expect(detailOf(await complete(upload.referenceId))['status']).toBe('waiting');
  await scan(upload.referenceId);
  expect((await rows(clientId))[0]).toMatchObject({
    status: 'ready',
    kind: 'writing',
    likes: 'CANARY-private-liked-words',
  });
  expect((await annotate(upload.referenceId, 'likes', 'Changed words')).code).toBe('ok');
  expect((await rows(clientId))[0]).toMatchObject({ kind: 'writing', likes: 'Changed words' });
  expect(detailOf(await complete(upload.referenceId))['status']).toBe('ready');
  expect(MEDIA_STORE.calls.slice(before).filter((name) => name !== 'head')).toEqual([]);
});

test.each(['virus', 'unreadable', 'mismatch'] as const)(
  'says why a file was refused, asked again: %s',
  async (refusal) => {
    const clientId = await referenceClient();
    const upload = await start(clientId);
    send(upload.detail);
    expect((await complete(upload.referenceId)).code).toBe('ok');
    await scan(upload.referenceId, refusal);
    expect(detailOf(await complete(upload.referenceId))).toEqual({
      referenceId: upload.referenceId,
      status: 'refused',
      refusal,
    });
    expect((await rows(clientId))[0]).toMatchObject({ status: 'refused', refusal });
    // It is not opened again: only removed, and uploaded anew.
    const removed = { operationId: randomUUID(), referenceId: upload.referenceId };
    expect((await as('/reference/remove', removed)).code).toBe('ok');
    expect(await rows(clientId)).toEqual([]);
  },
);

test.each([
  ['application/x-msdownload', 10, 'TYPE_UNSUPPORTED'],
  ['application/pdf', 25 * 1024 * 1024 + 1, 'TOO_LARGE_FOR_CLASS'],
])('refuses declaration %s of %s bytes before storage', async (type, byteCount, code) => {
  const clientId = await referenceClient();
  const before = MEDIA_STORE.calls.length;
  const answer = await as(
    '/reference/upload_start',
    { ...startBody(clientId), type, byteCount },
    tiaToken,
  );
  expect(answer.code).toBe(code);
  expect(MEDIA_STORE.calls.length).toBe(before);
  expect(await rows(clientId)).toEqual([]);
});

test.each(['type', 'digest'] as const)(
  'removes a completed object whose %s differs from its declaration',
  async (mismatch) => {
    const clientId = await referenceClient();
    const bytes = mismatch === 'type' ? new TextEncoder().encode('MZ made-up executable') : PDF;
    const body = {
      ...startBody(clientId, bytes),
      ...(mismatch === 'digest' ? { digest: `sha256:${'0'.repeat(64)}` } : {}),
    };
    const answer = await as('/reference/upload_start', body, tiaToken);
    expect(outcome(answer)).toEqual({ status: 200, code: 'ok' });
    const detail = answer.body['detail'] as Record<string, unknown>;
    send(detail, bytes);
    const count = MEDIA_STORE.objects.size;
    expect((await complete(String(detail['referenceId']))).code).toBe(
      mismatch === 'type' ? 'TYPE_MISMATCH' : 'UPLOAD_MISMATCH',
    );
    expect(MEDIA_STORE.objects.size).toBe(count);
    expect((await rows(clientId))[0]?.status).toBe('pending');
    expect(MEDIA_STORE.calls.at(-1)).toBe('remove');
  },
);

test.each([
  ['larger', 1],
  ['smaller', -1],
])('ends an upload with a part %s than declared before it is joined', async (_, by) => {
  const clientId = await referenceClient();
  const body = { ...startBody(clientId), byteCount: PDF.length - by };
  const answer = await as('/reference/upload_start', body, tiaToken);
  const detail = detailOf(answer);
  send(detail);
  const before = MEDIA_STORE.calls.length;
  const referenceId = String(detail['referenceId']);
  expect((await complete(referenceId)).code).toBe('UPLOAD_MISMATCH');
  expect(MEDIA_STORE.calls.slice(before)).toEqual(['listParts', 'abort']);
  expect((await rows(clientId))[0]?.status).toBe('pending');
  // Its upload is gone for good, so asked again it says to start anew.
  expect((await complete(referenceId)).code).toBe('UPLOAD_GONE');
  const scans = await harness.world.db.admin.execute(
    'select 1 from public.file_scans where reference_id = $1',
    [referenceId],
  );
  expect(scans).toEqual([]);
});

test('refuses incomplete uploads without sealing them and refuses writes to an archived client', async () => {
  const clientId = await referenceClient();
  const upload = await start(clientId);
  expect((await scannedComplete(upload.referenceId)).code).toBe('UPLOAD_INCOMPLETE');
  expect((await as('/client/archive', { operationId: randomUUID(), clientId })).code).toBe('ok');
  expect((await scannedComplete(upload.referenceId)).code).toBe('CLIENT_ARCHIVED');
  expect((await annotate(upload.referenceId, 'likes', 'Never saved')).code).toBe('CLIENT_ARCHIVED');
  expect((await as('/reference/upload_start', startBody(clientId), tiaToken)).code).toBe(
    'CLIENT_ARCHIVED',
  );
});
