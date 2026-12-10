// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { startCustody, type ProcessCustody } from '../../packages/core-custody/src/custody.ts';
import { startMediaCustody } from '../../packages/core-custody/src/media-process.ts';
import { openObjectWorld, storeEntry, within } from './object-store-fake.ts';

it('kills a paused generation and starts the next call on a fresh child', async () => {
  const world = await openObjectWorld({ lifecycleDays: 7 });
  const children: ProcessCustody[] = [];
  const managed = await startMediaCustody(
    {
      credentialsFile: world.writeCredentials([storeEntry('media_store', world.secret)]),
      destinations: [{ key: 'media_store', origin: world.origin, post: false }],
    },
    async (config) => {
      const child = await startCustody(config);
      children.push(child);
      return child;
    },
  );
  try {
    expect((await managed.object('media_store', 'locate', {}, within(5000))).kind).toBe('answer');
    const before = world.seen.length;
    process.kill(children[0]!.pid, 'SIGSTOP');
    const at = Date.now();
    expect(await managed.object('media_store', 'locate', {}, within(100))).toEqual({
      kind: 'expired',
    });
    expect(Date.now() - at).toBeLessThan(2000);
    expect(world.seen.length).toBe(before);
    expect((await managed.object('media_store', 'locate', {}, within(5000))).kind).toBe('answer');
    expect(children).toHaveLength(2);
    await children[0]!.stop();
    expect(() => process.kill(children[0]!.pid, 0)).toThrow();
    expect(world.seen.length).toBe(before + 1);
  } finally {
    await managed.stop();
    await world.close();
  }
});
