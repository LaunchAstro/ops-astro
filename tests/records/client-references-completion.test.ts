// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Validates declared type and size before storage, removes mismatched bytes, and permits ready status only after a consuming scan passes. Notes persist independently and archived clients refuse writes.
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withReferenceScanner } from '../../packages/core-commands/src/index.ts';
import { serverUrl } from '../acceptance/world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { as, outcome, tiaToken, useClientsWorld } from '../authority/c32-clients-world.ts';
import {
  annotate,
  complete,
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

test('keeps a reference pending until a consuming scanner passes, and saves each note independently', async () => {
  const clientId = await referenceClient();
  const upload = await start(clientId);
  send(upload.detail);
  expect((await complete(upload.referenceId)).code).toBe('REFERENCE_SCAN_UNAVAILABLE');
  expect((await rows(clientId))[0]?.status).toBe('pending');
  expect((await annotate(upload.referenceId, 'likes', 'CANARY-private-liked-words')).code).toBe(
    'ok',
  );
  expect((await annotate(upload.referenceId, 'kind', 'writing')).code).toBe('ok');
  expect((await scannedComplete(upload.referenceId)).code).toBe('ok');
  expect((await rows(clientId))[0]).toMatchObject({
    status: 'ready',
    kind: 'writing',
    likes: 'CANARY-private-liked-words',
  });
  expect((await annotate(upload.referenceId, 'likes', 'Changed words')).code).toBe('ok');
  expect((await rows(clientId))[0]).toMatchObject({ kind: 'writing', likes: 'Changed words' });
  expect((await complete(upload.referenceId)).code).toBe('ok');
});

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

test.each(['type', 'size', 'digest'] as const)(
  'removes a completed object whose %s differs from its declaration',
  async (mismatch) => {
    const clientId = await referenceClient();
    const bytes = mismatch === 'type' ? new TextEncoder().encode('MZ made-up executable') : PDF;
    const body = {
      ...startBody(clientId, bytes),
      ...(mismatch === 'size' ? { byteCount: bytes.length + 1 } : {}),
      ...(mismatch === 'digest' ? { digest: `sha256:${'0'.repeat(64)}` } : {}),
    };
    const answer = await as('/reference/upload_start', body, tiaToken);
    expect(outcome(answer)).toEqual({ status: 200, code: 'ok' });
    const detail = answer.body['detail'] as Record<string, unknown>;
    send(detail, bytes);
    const count = MEDIA_STORE.objects.size;
    expect((await scannedComplete(String(detail['referenceId']))).code).toBe(
      mismatch === 'type' ? 'TYPE_MISMATCH' : 'UPLOAD_MISMATCH',
    );
    expect(MEDIA_STORE.objects.size).toBe(count);
    expect((await rows(clientId))[0]?.status).toBe('pending');
    expect(MEDIA_STORE.calls.at(-1)).toBe('remove');
  },
);

test.each(['failed', 'passed'] as const)(
  'does not trust a scanner returning %s without consuming the bytes',
  async (verdict) => {
    const clientId = await referenceClient();
    const upload = await start(clientId);
    send(upload.detail);
    const answer = await withReferenceScanner(
      { engine: 'test-non-consuming', scan: () => Promise.resolve(verdict) },
      () => complete(upload.referenceId),
    );
    expect(answer.code).toBe('REFERENCE_SCAN_FAILED');
    expect((await rows(clientId))[0]?.status).toBe('pending');
    expect(MEDIA_STORE.calls.at(-1)).toBe('remove');
  },
);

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
