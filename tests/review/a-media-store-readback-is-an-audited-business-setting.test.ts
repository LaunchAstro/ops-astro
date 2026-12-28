// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: Exercises the media command through its real transaction and audit envelope.
import { composeApi } from '../../apps/api/server.ts';
import { startMediaStore } from '../../apps/api/media-store.ts';
import { createCli } from '../../apps/cli/client.ts';
import { runtimeKeys } from '../../packages/core-runtime/src/runtime-config.ts';
import { testSignIn } from '../support/sign-in.ts';
import { ISSUER, tokenFor } from '../api/fixture.ts';
import { openObjectWorld, storeEntry } from '../custody/object-store-fake.ts';
import { renderOf } from './media-world.ts';
import { BODY } from './media-command-world.ts';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { withMediaReadBack } from '../../packages/core-commands/src/commands/media-readback-context.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { c35World, type C35World } from './c35-world.ts';
import {
  readAuditEvents,
  verifyAuditChain,
} from '../../packages/core-commands/src/commands/audit.ts';
import { grantTo } from '../commands/fixture.ts';
import { outcome } from './media-command-world.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';

if (databaseUrlFromEnvironment() === undefined)
  throw new Error('This proof requires a test database');
let world: C35World;
beforeAll(async () => {
  world = await c35World('mediareadback');
}, 120_000);
afterAll(async () => {
  await world?.world.drop();
});

it('a settings manager records a fresh observation without opening uploads', async () => {
  await world.world.db.app.withBusiness(world.world.business, async (tx) => {
    await grantTo(tx, world.ava, 'manage', { kind: 'business', id: null }, false, 'settings');
  });
  const result = await withMediaReadBack(
    () => Promise.resolve({ bucket: 'review-media', location: 'oc', abortDays: 7 }),
    async () =>
      await executeCommand(world.world.db.app, world.world.business, world.ava.presented, 'api', {
        command: 'media.store_read_back',
        hint: 'oc',
        operationId: randomUUID(),
      }),
  );
  expect(outcome(result)).toBe('applied');
  const rows = await world.world.db.admin.execute(
    'select business_id, bucket, hint, reported_location, abort_incomplete_days from public.media_store_install',
  );
  expect(rows).toEqual([
    {
      business_id: world.world.business,
      bucket: 'review-media',
      hint: 'oc',
      reported_location: 'oc',
      abort_incomplete_days: 7,
    },
  ]);
});

it('a review grant cannot reach installation settings, nor can an agent', async () => {
  let calls = 0;
  await withMediaReadBack(
    () => {
      calls++;
      return Promise.resolve({ bucket: 'review-media', location: 'oc', abortDays: 7 });
    },
    async () => {
      const result = await executeCommand(
        world.world.db.app,
        world.world.business,
        world.dee.presented,
        'api',
        { command: 'media.store_read_back', hint: 'oc', operationId: randomUUID() },
      );
      expect(outcome(result)).not.toBe('applied');
      expect(
        outcome(
          await world.world.asAgent({
            command: 'media.store_read_back',
            hint: 'oc',
            operationId: randomUUID(),
          }),
        ),
      ).not.toBe('applied');
    },
  );
  expect(calls).toBe(0);
});

it('keeps observations inside their business and records each fresh binding in the audit chain', async () => {
  const before = await world.world.db.app.withBusiness(
    world.beta,
    async (tx) => await tx.query('select * from public.media_store_install'),
  );
  expect(before).toEqual([]);
  const operationId = randomUUID();
  await withMediaReadBack(
    () => Promise.resolve({ bucket: 'replacement-media', location: '', abortDays: 1 }),
    async () => {
      const body = { command: 'media.store_read_back' as const, hint: 'oc', operationId };
      expect(
        outcome(
          await executeCommand(
            world.world.db.app,
            world.world.business,
            world.ava.presented,
            'api',
            body,
          ),
        ),
      ).toBe('applied');
    },
  );
  const { rows, events, chain } = await world.world.db.app.withBusiness(
    world.world.business,
    async (tx) => ({
      rows: await tx.query(
        'select bucket, reported_location, abort_incomplete_days from public.media_store_install',
      ),
      events: await readAuditEvents(tx),
      chain: await verifyAuditChain(tx),
    }),
  );
  expect(rows).toEqual([
    { bucket: 'replacement-media', reported_location: '', abort_incomplete_days: 1 },
  ]);
  expect(events.filter((event) => event.operation_id === operationId)).toHaveLength(1);
  expect(chain.intact).toBe(true);
  expect(
    await world.world.db.app.withBusiness(
      world.beta,
      async (tx) => await tx.query('select * from public.media_store_install'),
    ),
  ).toEqual([]);
});

it('the composed API and CLI record custody readback while upload routes remain off', async () => {
  const remote = await openObjectWorld({ lifecycleDays: 7 });
  const media = await startMediaStore({
    kind: 'readback',
    ref: 'media_store',
    custody: {
      credentialsFile: remote.writeCredentials([storeEntry('media_store', remote.secret)]),
      destinations: [{ key: 'media_store', origin: remote.origin, post: false }],
    },
  });
  try {
    const cli = await cliFor(media);
    const observation = await cli.run('media.store_read_back', {
      hint: 'oc',
      operationId: randomUUID(),
    });
    expect(observation.status).toBe(200);
    const upload = await cli.run('media.upload_start', {
      taskId: world.taskA,
      ...renderOf(BODY),
      operationId: randomUUID(),
    });
    expect(upload.status).toBe(501);
    expect(upload.body).toMatchObject({ code: 'MEDIA_STORE_OFF' });
    expect(JSON.stringify([observation, upload]).includes(remote.secret)).toBe(false);
  } finally {
    await media.stop();
    await remote.close();
  }
});

async function cliFor(media: Awaited<ReturnType<typeof startMediaStore>>) {
  const api = composeApi({
    keys: runtimeKeys({ ...process.env }),
    database: world.world.db.app,
    admin: world.world.db.admin,
    signIn: testSignIn(ISSUER),
    mediaReadBack: media.readBack,
  }).app;
  const [business] = await world.world.db.admin.execute<{ key: string }>(
    'select key from public.businesses where id = $1',
    [world.world.business],
  );
  return createCli({
    businessKey: business!.key,
    credential: await tokenFor(world.ava.presented.subject),
    entry: 'person',
    transport: async (path, sent, bearer) =>
      await api.fetch(
        new Request(`http://api.test${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
          body: sent,
        }),
      ),
  });
}
