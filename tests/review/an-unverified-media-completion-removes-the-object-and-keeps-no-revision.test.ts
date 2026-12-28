// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: Exercises the media command through its real transaction and audit envelope.
import type { ObjectTransfers } from '../../packages/core-records/src/review/storage.ts';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { withMediaStore } from '../../packages/core-commands/src/index.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { c35World, type C35World } from './c35-world.ts';
import { mediaCommands, mediaStore, outcome, assetState } from './media-command-world.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';

if (databaseUrlFromEnvironment() === undefined)
  throw new Error('This proof requires a test database');
let world: C35World;
beforeAll(async () => {
  world = await c35World('mediaunverified');
}, 120_000);
afterAll(async () => {
  await world?.world.drop();
});

it('refuses a null digest, confirms deletion and records no revision', async () => {
  const store = mediaStore();
  const port: ObjectTransfers = store;
  const commands = mediaCommands(world, store);
  const { assetId } = await commands.sent(world.taskA);
  const complete = store.complete.bind(store);
  port.complete = async (key: string, uploadId: string, parts: readonly number[]) => {
    const result = await complete(key, uploadId, parts);
    return 'refused' in result ? result : { byteCount: result.byteCount, digest: null };
  };
  const result = await withMediaStore(
    store,
    async () =>
      await executeCommand(world.world.db.app, world.world.business, world.ava.presented, 'api', {
        command: 'media.upload_complete',
        assetId,
        operationId: randomUUID(),
      }),
  );
  expect(outcome(result)).toBe('UPLOAD_UNVERIFIED');
  expect(store.objects.size).toBe(0);
  expect(await world.count('review_revisions', world.world.business)).toBe(0);
});

it.each(['refusal', 'unconfirmed'])(
  'keeps an unverified object recoverable when deletion is %s',
  async (failure) => {
    const store = mediaStore();
    const port: ObjectTransfers = store;
    const commands = mediaCommands(world, store);
    const { assetId } = await commands.sent(world.taskA);
    const complete = store.complete.bind(store);
    port.complete = async (key, uploadId, parts) => {
      const result = await complete(key, uploadId, parts);
      return 'refused' in result ? result : { byteCount: result.byteCount, digest: null };
    };
    const remove = store.remove.bind(store);
    port.remove = () =>
      Promise.resolve(failure === 'refusal' ? { refused: 'STORE_UNAVAILABLE' } : false);
    expect(outcome(await commands.complete(world.ava, assetId))).toBe('STORE_REFUSED');
    expect(store.objects.size).toBe(1);
    expect(await assetState(world, assetId)).toBe('started');
    expect(await world.count('review_revisions', world.world.business)).toBe(0);
    port.remove = remove;
    expect(outcome(await commands.abandon(world.ava, assetId))).toBe('applied');
    expect(store.objects.size).toBe(0);
    expect(await assetState(world, assetId)).toBe('abandoned');
  },
);
