// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, beforeAll, expect, it } from 'vitest';
import { custodyObjectStore } from '../../packages/core-custody/src/media-custody.ts';
import { commandMediaStore } from '../../packages/core-records/src/review/media-budget.ts';
import { openObjectWorld, uuidKey, within, type ObjectWorld } from './object-store-fake.ts';

let world: ObjectWorld;
beforeAll(async () => {
  world = await openObjectWorld();
});
afterAll(async () => {
  await world?.close();
});

it('custody signs the attachment disposition as part of the bounded object URL', async () => {
  const key = uuidKey();
  const bytes = new Uint8Array([1, 2, 255]);
  world.objects.set(key, Buffer.from(bytes));
  const store = commandMediaStore(
    custodyObjectStore(world.custody, 'media_store', key.split('/')[0]!),
  );
  const signed = await store.signRead(key, 60, undefined, 'attachment');
  expect(signed).toHaveProperty('url');
  if ('refused' in signed) throw new Error('Attachment signing refused');
  const url = new URL(signed.url);
  expect(url.searchParams.get('response-content-disposition')).toBe('attachment');
  expect(url.searchParams.get('X-Amz-Expires')).toBe('60');
  expect((await world.sendSigned('GET', url.href)).status).toBe(200);
  url.searchParams.set('response-content-disposition', 'inline');
  expect((await world.sendSigned('GET', url.href)).status).toBe(403);
  expect(JSON.stringify(signed)).not.toContain(world.secret);
  expect(world.custody.stderr()).not.toContain(world.secret);
});

it.each(['inline', 'attachment; filename=unsafe.html', '', true, null])(
  'custody refuses an unsupported disposition %j without signing',
  async (disposition) => {
    const before = world.seen.length;
    expect(
      await world.custody.object(
        'media_store',
        'sign_read',
        {
          key: uuidKey(),
          lifeSeconds: 60,
          disposition,
        },
        within(5_000),
      ),
    ).toEqual({ kind: 'refused', code: 'CUSTODY_REQUEST_MALFORMED' });
    expect(world.seen).toHaveLength(before);
  },
);

it('an expired absolute deadline still prevents attachment signing', async () => {
  const key = uuidKey();
  const store = custodyObjectStore(world.custody, 'media_store', key.split('/')[0]!);
  expect(await store.signRead(key, 60, Date.now() - 1, 'attachment')).toEqual({
    refused: 'STORE_UNAVAILABLE',
  });
});
