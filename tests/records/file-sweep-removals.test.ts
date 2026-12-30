// SPDX-License-Identifier: AGPL-3.0-only
//
// #4004: a removal that stopped part way is ended by a sweep. A finished removal keeps the start it
// stood for counted against the upload limits, for the person who asked, whichever way it stopped.

import { afterEach, expect, it, vi } from 'vitest';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { tryAdvisoryLock } from '../../packages/core-records/src/index.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, member, useClientsWorld } from '../authority/c32-clients-world.ts';
import { gate, hold, waitingOn } from '../support/lock-waits.ts';
import {
  NOTHING,
  admin,
  alpha,
  sweep,
  sweepWithoutStore,
  sweepUntil,
  send,
  codeOf,
  type Uploaded,
  refusedFile,
  readyFile,
  entries,
  statusOf,
  removalOf,
  stoppedFor,
  dyingAt,
  receipts,
  under,
  expectStillCounted,
} from './file-sweep-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);
afterEach(() => vi.restoreAllMocks());

test('a removal whose process died is finished under its own identity, and its start still counts', async () => {
  const file = await readyFile();
  const removal = removalOf(file);
  await dyingAt(removal.operationId, async () => {
    await expect(send(file.who, removal)).rejects.toThrow('FILE_SWEEP_DIED');
  });
  expect(await statusOf(file.id)).toBe('removing');
  expect(await receipts(file.who)).toEqual([]);
  // Young, it may still be under way.
  expect(await sweep()).toEqual({ ...NOTHING, audited: 1 });
  expect(await statusOf(file.id)).toBe('removing');

  await stoppedFor(file.id);
  expect(await sweep()).toEqual({ ...NOTHING, removalsFinished: 1 });
  expect(await statusOf(file.id)).toBeUndefined();
  expect(MEDIA_STORE.objects.has(file.key)).toBe(false);
  expect(await receipts(file.who)).toEqual([
    { operation_id: removal.operationId, outcome: 'applied' },
  ]);
  expect(await entries(file.id)).toEqual([
    'reference.scan_passed by worker',
    'reference.remove_finished by worker',
  ]);
  expect(await under(removal.operationId)).toEqual([
    'reference.remove_prepared applied by person',
    'reference.remove failed by person',
    'reference.remove_finished applied by worker',
  ]);
  await expectStillCounted(file);
  // The person's own retry is answered as the removal they asked for, with no charge shown.
  const calls = MEDIA_STORE.calls.length;
  const answer = await send(file.who, removal);
  expect(answer).toMatchObject({ detail: { referenceId: file.id, removed: true } });
  expect(JSON.stringify(answer)).not.toContain('uploadCharge');
  expect(MEDIA_STORE.calls).toHaveLength(calls);
});

test('a removal the store refused is finished for the same person, and its start still counts', async () => {
  const file = await readyFile();
  const removal = removalOf(file);
  vi.spyOn(MEDIA_STORE, 'remove').mockImplementationOnce(async () => await Promise.resolve(false));
  expect(codeOf(await send(file.who, removal))).toBe('STORE_REFUSED');
  await stoppedFor(file.id);
  expect(await sweep()).toMatchObject({ removalsFinished: 1 });
  expect(await statusOf(file.id)).toBeUndefined();
  // The refusal was answered for good; the end stands beside it, under the sweep's identity.
  expect(await receipts(file.who)).toEqual([
    { operation_id: removal.operationId, outcome: 'refused' },
    { operation_id: `reference.sweep:${file.id}`, outcome: 'applied' },
  ]);
  expect(codeOf(await send(file.who, removal))).toBe('STORE_REFUSED');
  // Under what they asked: their act, the store's refusal, and the sweep's end of it. The last is
  // their own request just sent again, answered as before.
  expect(await under(removal.operationId)).toEqual([
    'reference.remove_prepared applied by person',
    'reference.remove refused by person',
    'reference.remove_finished applied by worker',
    'reference.remove replayed by person',
  ]);
  expect(await under(`reference.sweep:${file.id}`)).toEqual([
    'reference.remove_prepared applied by person',
  ]);
  await expectStillCounted(file);
});

test('a store that refuses the sweep too leaves nothing filed, and a later sweep ends it once', async () => {
  const file = await readyFile();
  const removal = removalOf(file);
  const remove = vi.spyOn(MEDIA_STORE, 'remove');
  const refuseOnce = () => remove.mockImplementationOnce(async () => await Promise.resolve(false));
  refuseOnce();
  expect(codeOf(await send(file.who, removal))).toBe('STORE_REFUSED');
  await stoppedFor(file.id);
  await sweepWithoutStore();
  for (let time = 0; time < 2; time += 1) {
    refuseOnce();
    // oxlint-disable-next-line no-await-in-loop -- one pass after another
    expect(await sweep()).toEqual(NOTHING);
    // oxlint-disable-next-line no-await-in-loop -- one pass after another
    expect(await under(`reference.sweep:${file.id}`)).toEqual([]);
  }
  expect(await receipts(file.who)).toEqual([
    { operation_id: removal.operationId, outcome: 'refused' },
  ]);
  expect(await sweep()).toEqual({ ...NOTHING, removalsFinished: 1 });
  expect(await entries(file.id)).toEqual([
    'reference.scan_passed by worker',
    'reference.remove_finished by worker',
  ]);
  expect(await sweep()).toEqual(NOTHING);
  await expectStillCounted(file);
});

/** A removal the store refused, old enough for a sweep, with its verdict already told. */
async function refusedRemoval(): Promise<Uploaded> {
  const file = await readyFile();
  vi.spyOn(MEDIA_STORE, 'remove').mockImplementationOnce(async () => await Promise.resolve(false));
  expect(codeOf(await send(file.who, removalOf(file)))).toBe('STORE_REFUSED');
  await stoppedFor(file.id);
  await sweepWithoutStore();
  return file;
}

/** The next object removal stops at the store until `release`; `asked` says it has got there. */
function heldStore() {
  const asked = gate();
  const answer = gate();
  const original = MEDIA_STORE.remove.bind(MEDIA_STORE);
  vi.spyOn(MEDIA_STORE, 'remove').mockImplementationOnce(async (key) => {
    asked.release();
    await answer.promise;
    return await original(key);
  });
  return { asked: asked.promise, release: answer.release };
}

test("a sweep beside a person's new removal leaves it to them, and it counts once", async () => {
  const file = await refusedRemoval();
  const store = heldStore();
  const removal = removalOf(file);
  const removing = send(file.who, removal);
  try {
    await store.asked;
    expect(await sweep()).toEqual(NOTHING);
  } finally {
    store.release();
  }
  expect(codeOf(await removing)).toBe('applied');
  expect(await sweep()).toEqual(NOTHING);
  expect(await receipts(file.who)).toContainEqual({
    operation_id: removal.operationId,
    outcome: 'applied',
  });
  expect(await under(`reference.sweep:${file.id}`)).toEqual([]);
  await expectStillCounted(file);
});

test("a person's removal holds the scan before the chain, so a sweep's verdicts can't lock it out", async () => {
  // Its verdict is still owed, so both want the scan's row and the chain.
  const file = await readyFile();
  const store = heldStore();
  const removing = send(file.who, removalOf(file));
  await store.asked;
  const sweeping = sweepUntil(Date.now() + 5000);
  try {
    // The person has the chain now. A sweep that got the scan's row would be waiting for it here.
    await Promise.race([
      sweeping,
      waitingOn(admin(), 'advisory', 'insert into audit_events').catch(() => null),
    ]);
  } finally {
    store.release();
  }
  const [removed, swept] = await Promise.all([removing, sweeping]);
  expect(codeOf(removed)).toBe('applied');
  expect(swept).toEqual(NOTHING);
  // Once: a command thrown out of a deadlock is tried again unseen, and would ask twice.
  expect(MEDIA_STORE.remove).toHaveBeenCalledTimes(1);
  expect(await entries(file.id)).toEqual(['reference.scan_passed by worker']);
});

test("a removal that waits for a sweep's scan keeps nobody else from the chain", async () => {
  const file = await refusedFile('virus');
  await sweepWithoutStore();
  const store = heldStore();
  const sweeping = sweep();
  let removing: Promise<CommandResult> | undefined;
  try {
    await store.asked;
    removing = send(file.who, removalOf(file));
    await waitingOn(admin(), 'transactionid', 'from public.file_scans');
    // On a connection of its own: the sweep has the application's only one.
    let free = false;
    const chain = await hold(harness.world.db.appUrl, alpha(), async (tx) => {
      free = await tryAdvisoryLock(tx, alpha().toLowerCase());
    });
    await chain.letGo();
    expect(free).toBe(true);
  } finally {
    store.release();
  }
  expect(await sweeping).toEqual({ ...NOTHING, objectsRemoved: 1 });
  expect(codeOf(await removing)).toBe('applied');
});

test("a person's new removal beside a sweep is told plainly that the file is gone, and it counts once", async () => {
  const file = await refusedRemoval();
  const store = heldStore();
  const sweeping = sweep();
  let removing: Promise<CommandResult> | undefined;
  try {
    await store.asked;
    removing = send(file.who, removalOf(file));
    await waitingOn(admin(), 'transactionid', 'from public.clients');
  } finally {
    store.release();
  }
  expect(await sweeping).toEqual({ ...NOTHING, removalsFinished: 1 });
  expect(codeOf(await removing)).toBe('NOT_FOUND');
  expect((await receipts(file.who)).filter((row) => row.outcome === 'applied')).toEqual([
    { operation_id: `reference.sweep:${file.id}`, outcome: 'applied' },
  ]);
  await expectStillCounted(file);
});

test("a removal two people asked for is finished as the first one's", async () => {
  const file = await readyFile();
  const ada = member(harness.world.ada);
  const remove = vi.spyOn(MEDIA_STORE, 'remove');
  remove.mockImplementationOnce(async () => await Promise.resolve(false));
  expect(codeOf(await send(file.who, removalOf(file)))).toBe('STORE_REFUSED');
  remove.mockImplementationOnce(async () => await Promise.resolve(false));
  expect(codeOf(await send(ada, removalOf(file)))).toBe('STORE_REFUSED');
  await stoppedFor(file.id);
  expect(await sweep()).toMatchObject({ removalsFinished: 1 });
  expect(await receipts(file.who)).toContainEqual({
    operation_id: `reference.sweep:${file.id}`,
    outcome: 'applied',
  });
  await expectStillCounted(file);
});

test('a removal nobody prepared is left to who began it, and told of after a day', async () => {
  const file = await readyFile();
  await admin().execute(
    `update public.client_references
        set status = 'removing', scan_engine = null, scanned_at = null where id = $1`,
    [file.id],
  );
  await stoppedFor(file.id, '25 hours');
  expect(await sweep()).toMatchObject({ removalsFinished: 0, stuck: 1 });
  expect(await statusOf(file.id)).toBe('removing');
  expect(MEDIA_STORE.objects.has(file.key)).toBe(true);
  await admin().execute('delete from public.client_references where id = $1', [file.id]);
});
