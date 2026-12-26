// SPDX-License-Identifier: AGPL-3.0-only
//
// A finish whose answer was lost (#4004). The store joined the parts and nobody heard: its answer
// did not arrive, its look at the new object failed, or the row's own commit did. The row still says
// `pending` and the store no longer knows the upload. Asked again under a new operation id, the
// finish asks for the object itself: there and whole, the file goes on to its check; not there, it
// is uploaded anew; and while the store says neither, nothing is decided and it can be asked again.
//
// Red on main: such a row stays pending for good.
import { afterEach, expect, it, vi } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { detailOf, harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import { MediaStoreDouble } from '../review/media-store-double.ts';
import {
  complete,
  PDF,
  referenceClient,
  rows,
  scan,
  send,
  start,
} from './client-references-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);
const DOWN = { refused: 'STORE_UNAVAILABLE' } as const;

afterEach(() => {
  vi.restoreAllMocks();
});

async function whole(): Promise<{ readonly clientId: string; readonly referenceId: string }> {
  const clientId = await referenceClient();
  const upload = await start(clientId);
  send(upload.detail);
  return { clientId, referenceId: upload.referenceId };
}

/** The store joins the parts, and its answer never arrives. */
const loseTheAnswer = (answer: () => unknown = () => DOWN): void => {
  vi.spyOn(MEDIA_STORE, 'complete').mockImplementationOnce(async (key, uploadId, parts) => {
    await MediaStoreDouble.prototype.complete.call(MEDIA_STORE, key, uploadId, parts);
    return answer() as typeof DOWN;
  });
};
const keyOf = async (referenceId: string): Promise<string> => {
  const [row] = await harness.world.db.admin.execute<{ object_key: string }>(
    'select object_key from public.client_references where id = $1',
    [referenceId],
  );
  return String(row?.object_key);
};

test.each([
  ['the store did not answer', () => DOWN],
  [
    'the connection broke',
    () => {
      throw new Error('media store deadline expired');
    },
  ],
])('goes on to the check when it is asked again after %s', async (_, answer) => {
  const { clientId, referenceId } = await whole();
  loseTheAnswer(answer);
  expect((await complete(referenceId)).code).toBe('STORE_REFUSED');
  expect((await rows(clientId))[0]?.status).toBe('pending');
  expect(MEDIA_STORE.objects.has(await keyOf(referenceId)), 'the joined object stays').toBe(true);
  const again = await complete(referenceId);
  expect(again.code).toBe('ok');
  expect(detailOf(again)['status']).toBe('waiting');
  await scan(referenceId);
  expect((await rows(clientId))[0]?.status).toBe('ready');
});

test('goes on when only the look at the joined file failed', async () => {
  const { clientId, referenceId } = await whole();
  vi.spyOn(MEDIA_STORE, 'readRange').mockResolvedValueOnce(DOWN);
  expect((await complete(referenceId)).code).toBe('STORE_REFUSED');
  expect(MEDIA_STORE.objects.has(await keyOf(referenceId))).toBe(true);
  expect(detailOf(await complete(referenceId))['status']).toBe('waiting');
  expect((await rows(clientId))[0]?.status).toBe('waiting');
});

test('decides nothing while the store does not say whether the file is there', async () => {
  const { clientId, referenceId } = await whole();
  loseTheAnswer();
  expect((await complete(referenceId)).code).toBe('STORE_REFUSED');
  vi.spyOn(MEDIA_STORE, 'head').mockResolvedValueOnce(DOWN as never);
  expect((await complete(referenceId)).code).toBe('STORE_REFUSED');
  expect((await rows(clientId))[0]?.status).toBe('pending');
  expect(MEDIA_STORE.objects.has(await keyOf(referenceId))).toBe(true);
  expect(detailOf(await complete(referenceId))['status']).toBe('waiting');
});

test('says to start again only when the store says there is no such file', async () => {
  const { clientId, referenceId } = await whole();
  loseTheAnswer();
  await complete(referenceId);
  MEDIA_STORE.objects.delete(await keyOf(referenceId));
  expect((await complete(referenceId)).code).toBe('UPLOAD_GONE');
  expect((await rows(clientId))[0]?.status).toBe('pending');
});

test.each([
  ['another size', new Uint8Array([...PDF, 10]), 'UPLOAD_MISMATCH'],
  ['another type', new Uint8Array(PDF.length).fill(65), 'TYPE_MISMATCH'],
])('takes away a found file of %s, and never checks it', async (_, bytes, code) => {
  const { clientId, referenceId } = await whole();
  loseTheAnswer();
  await complete(referenceId);
  const key = await keyOf(referenceId);
  MEDIA_STORE.objects.set(key, bytes);
  expect((await complete(referenceId)).code).toBe(code);
  expect(MEDIA_STORE.objects.has(key)).toBe(false);
  expect((await rows(clientId))[0]?.status).toBe('pending');
});
