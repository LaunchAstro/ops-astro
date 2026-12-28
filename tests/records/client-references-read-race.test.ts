// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Separate connections prove remove against sign in both orders and remove waiting for annotation.
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { connect } from '../../packages/core-records/src/tenancy/database.ts';
import { withMediaStore } from '../../packages/core-commands/src/index.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { annotateReference } from '../../packages/core-records/src/voice/references.ts';
import { serverUrl } from '../acceptance/world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import {
  as,
  harness,
  member,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { holdClient, sendOwn } from './brand-voice-submit-racers.ts';
import { grantAtClient } from './brand-voice-world.ts';
import { gate, waitingOn } from '../support/lock-waits.ts';
import { referenceClient, rows, scannedComplete, send, start } from './client-references-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);

async function ready() {
  const clientId = await referenceClient();
  const upload = await start(clientId);
  send(upload.detail);
  expect((await scannedComplete(upload.referenceId)).status).toBe(200);
  return { clientId, referenceId: upload.referenceId };
}

const removeOwn = (referenceId: string) =>
  withMediaStore(MEDIA_STORE, () =>
    sendOwn(harness.world.db.appUrl, harness.world.alpha, member(harness.world.ada), {
      command: 'reference.remove',
      operationId: randomUUID(),
      referenceId,
    }),
  );

async function signOwn(referenceId: string) {
  const { world } = harness;
  const db = connect(world.db.appUrl, { source: 'reference-read-racer' });
  try {
    return await withMediaStore(MEDIA_STORE, () =>
      executeRead(db, world.alpha, world.ada.presented, {
        read: 'reference.sign_read',
        referenceId,
      }),
    );
  } finally {
    await db.close();
  }
}

test('remove waits for an in-flight signing read then the issued link cannot fetch deleted bytes', async () => {
  const file = await ready();
  const entered = gate();
  const release = gate();
  const original = MEDIA_STORE.signRead.bind(MEDIA_STORE);
  const spy = vi.spyOn(MEDIA_STORE, 'signRead').mockImplementation(async (...args) => {
    entered.release();
    await release.promise;
    return await original(...args);
  });
  const signing = signOwn(file.referenceId);
  let removal: ReturnType<typeof removeOwn> | undefined;
  try {
    await entered.promise;
    removal = removeOwn(file.referenceId);
    await waitingOn(harness.world.db.admin, 'transactionid', 'public.clients');
  } finally {
    release.release();
    await Promise.allSettled([signing, removal]);
    spy.mockRestore();
  }
  const signed = await signing;
  expect(signed).toHaveProperty('url');
  if (!('url' in signed)) throw new Error('Expected a signed reference');
  expect(await removal).not.toHaveProperty('refused');
  expect(MEDIA_STORE.send('GET', signed.url, new Uint8Array()).status).toBe(404);
});

test('signing queued behind removal returns no URL and makes no store signing call', async () => {
  const file = await ready();
  const entered = gate();
  const release = gate();
  const original = MEDIA_STORE.remove.bind(MEDIA_STORE);
  const spy = vi.spyOn(MEDIA_STORE, 'remove').mockImplementation(async (key) => {
    entered.release();
    await release.promise;
    return await original(key);
  });
  const before = MEDIA_STORE.calls.filter((call) => call === 'signRead').length;
  const removal = removeOwn(file.referenceId);
  let signing: ReturnType<typeof signOwn> | undefined;
  try {
    await entered.promise;
    signing = signOwn(file.referenceId);
    await waitingOn(harness.world.db.admin, 'transactionid', 'public.clients');
  } finally {
    release.release();
    await Promise.allSettled([signing, removal]);
    spy.mockRestore();
  }
  expect(await removal).not.toHaveProperty('refused');
  expect(await signing).toMatchObject({ refused: true, code: 'NOT_FOUND' });
  expect(MEDIA_STORE.calls.filter((call) => call === 'signRead')).toHaveLength(before);
});

test('remove waits for an already-started note save on another connection', async () => {
  const file = await ready();
  const entered = gate();
  const release = gate();
  const db = connect(harness.world.db.appUrl, { source: 'reference-note-racer' });
  const note = db.withBusiness(harness.world.alpha, async (tx) => {
    const answer = await annotateReference(
      tx,
      file.referenceId,
      tia.personId,
      { field: 'likes', value: 'Completed before removal' },
      // oxlint-disable-next-line unicorn/no-useless-undefined -- the judge returns an explicit absent refusal
      () => Promise.resolve(undefined),
    );
    entered.release();
    await release.promise;
    return answer;
  });
  let removal: ReturnType<typeof removeOwn> | undefined;
  try {
    await entered.promise;
    removal = removeOwn(file.referenceId);
    await waitingOn(harness.world.db.admin, 'transactionid', 'public.clients');
  } finally {
    release.release();
    await Promise.allSettled([note, removal]);
    await db.close();
  }
  expect(await note).toEqual({ changed: true });
  expect(await removal).not.toHaveProperty('refused');
  expect(await rows(file.clientId)).toEqual([]);
});

test('a grant revoked while signing waits on the client prevents any store call', async () => {
  const file = await ready();
  await grantAtClient(tia, file.clientId, 'questionnaire', 'read');
  const held = await holdClient(harness.world.db.appUrl, harness.world.alpha, file.clientId);
  const before = MEDIA_STORE.calls.length;
  const signing = withMediaStore(MEDIA_STORE, () =>
    as('/reference/sign_read', { referenceId: file.referenceId }, tiaToken),
  );
  try {
    await waitingOn(harness.world.db.admin, 'transactionid', 'public.clients');
    await harness.world.db.admin.execute(
      `update public.grants set revoked_at = greatest(now(), granted_at)
        where business_id = $1 and subject_kind = 'person' and subject_id = $2
          and scope_id = $3 and collection = 'questionnaire' and action = 'read'`,
      [harness.world.alpha, tia.personId, file.clientId],
    );
  } finally {
    await held.letGo();
  }
  const answer = await signing;
  expect(answer.status).not.toBe(200);
  expect(answer.text).not.toContain('X-Amz');
  expect(MEDIA_STORE.calls).toHaveLength(before);
});
