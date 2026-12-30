// SPDX-License-Identifier: AGPL-3.0-only
//
// #4004: what a stored reference file still owes after the act is over, paid by a sweep of the
// business: the audit entry of each verdict and reopening, and the object of a refused file. A
// sweep waits for nobody and stays in its business.

import { afterEach, expect, it, vi } from 'vitest';
import { sweepFiles } from '../../packages/core-commands/src/index.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import { claimScan, landScan, missScan } from '../support/file-scans.ts';
import { hold } from '../support/lock-waits.ts';
import { PDF } from './client-references-world.ts';
import {
  NOTHING,
  admin,
  alpha,
  sweep,
  sweepWithoutStore,
  sweepUntil,
  send,
  codeOf,
  waitingFile,
  refusedFile,
  readyFile,
  entries,
  statusOf,
  removalOf,
  stoppedFor,
} from './file-sweep-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);
afterEach(() => vi.restoreAllMocks());

test('each verdict is written to the chain once, by the worker, naming the file and nothing of it', async () => {
  const clean = await readyFile();
  const refused = await refusedFile('unreadable');
  expect(await sweepWithoutStore()).toEqual({ ...NOTHING, audited: 2 });
  expect(await entries(clean.id)).toEqual(['reference.scan_passed by worker']);
  expect(await entries(refused.id)).toEqual(['reference.scan_refused by worker']);
  expect(await sweepWithoutStore()).toEqual(NOTHING);
  const [told] = await admin().execute<{ readonly text: string }>(
    'select row_to_json(a)::text as text from public.audit_events a where subject_record_id = $1',
    [clean.id],
  );
  expect(told?.text).not.toContain(clean.key);
  expect(told?.text).not.toContain('made-up-tag');
  // Without a store nothing was asked of one.
  expect(MEDIA_STORE.objects.has(refused.key)).toBe(true);
  expect(await sweep()).toEqual({ ...NOTHING, objectsRemoved: 1 });
});

test('a refused file loses its object once; one the store will not give up stays owed', async () => {
  const file = await refusedFile('virus');
  const remove = vi.spyOn(MEDIA_STORE, 'remove');
  remove.mockImplementationOnce(
    async () => await Promise.reject(new Error('PRIVATE_STORE_CANARY')),
  );
  expect(await sweep()).toEqual({ ...NOTHING, audited: 1 });
  expect(MEDIA_STORE.objects.has(file.key)).toBe(true);
  expect(await sweep()).toEqual({ ...NOTHING, objectsRemoved: 1 });
  expect(MEDIA_STORE.objects.has(file.key)).toBe(false);
  expect(await sweep()).toEqual(NOTHING);
  expect(remove).toHaveBeenCalledTimes(2);
  // The person still sees what happened to it.
  expect(await statusOf(file.id)).toBe('refused');
});

test('a file refused as missing is left alone, so one put back can be opened again', async () => {
  const file = await waitingFile();
  MEDIA_STORE.objects.delete(file.key);
  await missScan(admin(), alpha(), file.id);
  MEDIA_STORE.objects.set(file.key, PDF);
  expect(await sweep()).toEqual({ ...NOTHING, audited: 1 });
  expect(MEDIA_STORE.objects.has(file.key)).toBe(true);
  await admin().execute('select ops.reopen_file_scan($1, $2, $3)', [
    alpha(),
    file.id,
    'put back from the copy',
  ]);
  await landScan(admin(), alpha(), file.id);
  expect(await statusOf(file.id)).toBe('ready');
  expect(await sweep()).toEqual({ ...NOTHING, audited: 2 });
  expect(await entries(file.id)).toEqual([
    'reference.scan_refused by worker',
    'reference.scan_reopened by worker',
    'reference.scan_passed by worker',
  ]);
});

test('a verdict set aside before anyone told of it is told from the reopening', async () => {
  const file = await readyFile();
  await admin().execute('select ops.reopen_file_scan($1, $2, $3)', [
    alpha(),
    file.id,
    'replaced from the copy',
  ]);
  expect(await sweep()).toEqual({ ...NOTHING, audited: 2 });
  expect(await entries(file.id)).toEqual([
    'reference.scan_passed by worker',
    'reference.scan_reopened by worker',
  ]);
  expect(await sweep()).toEqual(NOTHING);
});

test('a file removed before any sweep has its verdict in the chain', async () => {
  const file = await refusedFile('mismatch');
  expect(codeOf(await send(file.who, removalOf(file)))).toBe('applied');
  expect(await statusOf(file.id)).toBeUndefined();
  expect(await entries(file.id)).toEqual(['reference.scan_refused by worker']);
  expect(await sweep()).toEqual(NOTHING);
});

// The hosted pass gives each transaction a deadline, and with it sets every statement's lock limit.
test.each([
  { pass: 'on its interval', left: undefined },
  { pass: 'under a deadline', left: 5000 },
])('a sweep $pass waits for nobody: what somebody holds is left for the next', async ({ left }) => {
  const passing = async () =>
    left === undefined ? await sweep() : await sweepUntil(Date.now() + left);
  const removed = await readyFile();
  vi.spyOn(MEDIA_STORE, 'remove').mockImplementationOnce(async () => await Promise.resolve(false));
  expect(codeOf(await send(removed.who, removalOf(removed)))).toBe('STORE_REFUSED');
  await stoppedFor(removed.id);
  await sweepWithoutStore();
  const held = await hold(harness.world.db.appUrl, alpha(), async (tx) => {
    await tx.query('select 1 from public.clients where business_id = $1 and id = $2 for update', [
      alpha(),
      removed.clientId,
    ]);
  });
  const calls = MEDIA_STORE.calls.length;
  try {
    // One that waited its deadline out would be cancelled there, and fail.
    expect(await passing()).toEqual(NOTHING);
    expect(MEDIA_STORE.calls).toHaveLength(calls);
  } finally {
    await held.letGo();
  }
  expect(await passing()).toEqual({ ...NOTHING, removalsFinished: 1 });
});

test('a sweep of one business touches nothing of another', async () => {
  const file = await refusedFile('virus');
  expect(await sweepFiles(harness.world.db.app, harness.world.bravo, MEDIA_STORE)).toEqual(NOTHING);
  expect(MEDIA_STORE.objects.has(file.key)).toBe(true);
  expect(await entries(file.id)).toEqual([]);
  expect(await sweep()).toEqual({ ...NOTHING, audited: 1, objectsRemoved: 1 });
});

test('a scan under way owes nothing yet', async () => {
  const file = await waitingFile();
  await claimScan(admin(), alpha(), file.id);
  expect(await sweep()).toEqual(NOTHING);
  expect(await statusOf(file.id)).toBe('waiting');
});
