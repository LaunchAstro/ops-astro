// SPDX-License-Identifier: AGPL-3.0-only
//
// A removal beside what can happen while it runs (#3312): the uploader's finish, before it and
// behind it, and the remover's right ending between its two transactions. Each order is held by a
// store call that waits for the test or by the database, never by a sleep.
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { withReferenceStore } from '../../packages/core-commands/src/index.ts';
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
import { grantTo } from '../commands/fixture.ts';
import { gate, waitingOn } from '../support/lock-waits.ts';
import { codeOf, sendOwn } from './brand-voice-submit-racers.ts';
import { referenceClient, rows, scannedComplete, send, start } from './client-references-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);

/** A command on a connection of its own, by the uploader or the owner. */
const own = (who: Parameters<typeof sendOwn>[2], command: string, referenceId: string) =>
  withReferenceStore(MEDIA_STORE, () =>
    sendOwn(harness.world.db.appUrl, harness.world.alpha, who, {
      command,
      operationId: randomUUID(),
      referenceId,
    }),
  );
const finish = (referenceId: string) => own(tia, 'reference.upload_complete', referenceId);
const remove = (referenceId: string) =>
  own(member(harness.world.ada), 'reference.remove', referenceId);
const scansOf = (referenceId: string) =>
  harness.world.db.admin.execute('select 1 from public.file_scans where reference_id = $1', [
    referenceId,
  ]);

async function sentUpload() {
  const clientId = await referenceClient();
  const upload = await start(clientId);
  send(upload.detail);
  return { clientId, referenceId: upload.referenceId };
}

/** Runs `first` until it is inside the store's `at`, then `second` until it waits on the client. */
async function oneBehindTheOther<A, B>(
  at: 'complete' | 'abort',
  first: () => Promise<A>,
  second: () => Promise<B>,
): Promise<readonly [A, B]> {
  const entered = gate();
  const release = gate();
  const original = MEDIA_STORE[at].bind(MEDIA_STORE) as (...call: unknown[]) => Promise<unknown>;
  const spy = vi.spyOn(MEDIA_STORE, at).mockImplementationOnce((async (...call: unknown[]) => {
    entered.release();
    await release.promise;
    return await original(...call);
  }) as never);
  const running = first();
  let behind: Promise<B> | undefined;
  try {
    await Promise.race([
      entered.promise,
      running.then(() => {
        throw new Error(`The first ended before the store's ${at}`);
      }),
    ]);
    behind = second();
    await waitingOn(harness.world.db.admin, 'transactionid', 'public.clients');
  } finally {
    release.release();
    await Promise.allSettled([running, behind]);
    spy.mockRestore();
  }
  return [await running, await behind];
}

test('a removal behind a finish takes the file that became whole, and its scan with it', async () => {
  const file = await sentUpload();
  const [finished, removed] = await oneBehindTheOther(
    'complete',
    () => finish(file.referenceId),
    () => remove(file.referenceId),
  );
  expect(finished).toMatchObject({ detail: { status: 'waiting' } });
  expect(removed).toMatchObject({ detail: { referenceId: file.referenceId, removed: true } });
  expect(await rows(file.clientId)).toEqual([]);
  expect(await scansOf(file.referenceId)).toEqual([]);
  expect([...MEDIA_STORE.objects.keys()].some((key) => key.includes(file.referenceId))).toBe(false);
});

test('a finish behind a removal makes no file whole and nothing for the scanner', async () => {
  const file = await sentUpload();
  const before = MEDIA_STORE.calls.filter((name) => name === 'complete').length;
  const [removed, finished] = await oneBehindTheOther(
    'abort',
    () => remove(file.referenceId),
    () => finish(file.referenceId),
  );
  expect(removed).toMatchObject({ detail: { referenceId: file.referenceId, removed: true } });
  expect(codeOf(finished)).toBe('NOT_FOUND');
  expect(MEDIA_STORE.calls.filter((name) => name === 'complete')).toHaveLength(before);
  expect(await rows(file.clientId)).toEqual([]);
  expect(await scansOf(file.referenceId)).toEqual([]);
});

/** Ends the grant as the removal's first transaction commits, behind its own last check. */
async function endGrantAtThePreparation(
  grantId: string,
  operationId: string,
): Promise<() => Promise<void>> {
  for (const id of [grantId, operationId])
    if (!/^[0-9a-f-]{36}$/u.test(id)) throw new Error('Needs generated ids');
  const { admin } = harness.world.db;
  await admin.execute(`create function public.reference_removal_grant_ends() returns trigger
    language plpgsql security definer as $$ begin
      update public.grants set revoked_at = greatest(clock_timestamp(), granted_at)
       where id = '${grantId}';
      return null;
    end $$`);
  const undo = async () => {
    await admin.execute('drop function public.reference_removal_grant_ends() cascade');
  };
  try {
    await admin.execute(`create constraint trigger reference_removal_grant_ends
      after insert on public.audit_events deferrable initially deferred for each row
      when (new.operation_id = '${operationId}' and new.command = 'reference.remove_prepared')
      execute function public.reference_removal_grant_ends()`);
  } catch (cause) {
    await undo();
    throw cause;
  }
  return undo;
}

test('a right that ends between the two steps leaves the bytes, and the owner finishes it', async () => {
  const file = await sentUpload();
  expect((await scannedComplete(file.referenceId)).code).toBe('ok');
  const grantId = await harness.world.db.app.withBusiness(harness.world.alpha, (tx) =>
    grantTo(tx, tia, 'manage', { kind: 'party', id: file.clientId }, false, 'questionnaire'),
  );
  const request = { operationId: randomUUID(), referenceId: file.referenceId };
  const undo = await endGrantAtThePreparation(grantId, request.operationId);
  const before = MEDIA_STORE.calls.length;
  let refused: Awaited<ReturnType<typeof as>>;
  try {
    refused = await as('/reference/remove', request, tiaToken);
  } finally {
    await undo();
  }
  expect([refused.status, refused.code]).toEqual([403, 'SCOPE_NOT_GRANTED']);
  expect(MEDIA_STORE.calls).toHaveLength(before);
  expect(await rows(file.clientId)).toMatchObject([
    { referenceId: file.referenceId, status: 'removing' },
  ]);
  // Sent again under the same id it is refused again, and still nothing is asked of the store.
  expect((await as('/reference/remove', request, tiaToken)).code).toBe('SCOPE_NOT_GRANTED');
  expect(MEDIA_STORE.calls).toHaveLength(before);
  const owner = await as('/reference/remove', {
    operationId: randomUUID(),
    referenceId: file.referenceId,
  });
  expect(owner.status).toBe(200);
  expect(await rows(file.clientId)).toEqual([]);
});
