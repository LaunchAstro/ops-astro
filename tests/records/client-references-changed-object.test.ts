// SPDX-License-Identifier: AGPL-3.0-only
//
// A file is given out only while the store still holds the very object that was checked (#4004).
// Every download asks with the tag the scanner saw. Another object under the key, of the same size
// or none at all, gives no link, to anybody, however often it is asked for; the operator is told
// once for each such object, in the same statement that marks it. A hand-over leaves that one file
// out by name and carries the rest.
//
// Red before this change: the replaced object is handed out.
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { serverUrl, type Answer } from '../acceptance/world.ts';
import { connect } from '../../packages/core-records/src/tenancy/database.ts';
import { noteStoredFileChanged } from '../../packages/core-records/src/voice/reference-reading.ts';
import { executeRead, MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { as, harness, tia, tiaToken, useClientsWorld } from '../authority/c32-clients-world.ts';
import { hold } from '../support/lock-waits.ts';
import { clientPerson, grantAtClient } from './brand-voice-world.ts';
import { READY_AT, fill, submit } from './brand-voice-submit-world.ts';
import {
  PDF,
  referenceClient,
  scan,
  scannedComplete,
  send,
  start,
} from './client-references-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);
/** As long as the checked file, and not it. */
const OTHER = PDF.map((byte) => (byte === 97 ? 98 : byte));
const CHANGED =
  'This file changed after it was checked, so it is not handed over. Ask for it to be uploaded again.';

afterEach(() => {
  vi.restoreAllMocks();
});

async function readyFile(clientId?: string) {
  const at = clientId ?? (await referenceClient());
  if (clientId === undefined) await grantAtClient(tia, at, 'questionnaire', 'read');
  const { referenceId } = await start(at).then((upload) => {
    send(upload.detail);
    return upload;
  });
  expect((await scannedComplete(referenceId)).code).toBe('ok');
  const [row] = await harness.world.db.admin.execute<{ object_key: string; seen_tag: string }>(
    `select r.object_key, s.seen_tag from public.client_references r
       join public.file_scans s on s.reference_id = r.id where r.id = $1`,
    [referenceId],
  );
  if (row === undefined) throw new Error('No ready file');
  return { clientId: at, referenceId, key: row.object_key, tag: row.seen_tag };
}
const sign = (referenceId: string, token: string = tiaToken): Promise<Answer> =>
  as('/reference/sign_read', { referenceId }, token);
/** The same read on a connection of its own. */
async function signOwn(referenceId: string, who: typeof tia.presented): Promise<unknown> {
  const { world } = harness;
  const own = connect(world.db.appUrl, { source: 'reference-read-racer' });
  try {
    return await executeRead(own, world.alpha, who, { read: 'reference.sign_read', referenceId });
  } finally {
    await own.close();
  }
}
const signals = async (): Promise<readonly Record<string, unknown>[]> =>
  await harness.world.db.admin.execute(
    `select kind, scope, weight, event from ops.api_events where kind = 'stored-file-changed'`,
  );
const markOf = async (referenceId: string): Promise<unknown> => {
  const [row] = await harness.world.db.admin.execute<{ at: Date | null }>(
    'select found_changed_at as at from public.file_scans where reference_id = $1',
    [referenceId],
  );
  return row?.at ?? null;
};
function refusedOf(answer: Answer): void {
  expect(answer.code).toBe('REFERENCE_NOT_READY');
  expect(answer.body).not.toHaveProperty('url');
  expect(answer.text).not.toContain('X-Amz');
}

test('asks the store with the tag the scanner saw, for a minute and as an attachment', async () => {
  const file = await readyFile();
  const spy = vi.spyOn(MEDIA_STORE, 'signRead');
  const signed = await sign(file.referenceId);
  expect(signed.code).toBe('ok');
  expect(spy).toHaveBeenCalledOnce();
  const [key, life, , disposition, tag] = spy.mock.calls[0] ?? [];
  expect([key, life, disposition, tag]).toEqual([file.key, 60, 'attachment', file.tag]);
  expect(MEDIA_STORE.send('GET', String(signed.body['url']), new Uint8Array())).toEqual({
    status: 200,
    body: PDF,
  });
  expect(await markOf(file.referenceId)).toBeNull();
});

test.each(['replaced', 'gone'] as const)(
  'a checked file %s at the store gives nobody a link, each time, and rings once',
  async (how) => {
    const file = await readyFile();
    expect(OTHER).toHaveLength(PDF.length);
    if (how === 'gone') MEDIA_STORE.objects.delete(file.key);
    else MEDIA_STORE.objects.set(file.key, OTHER);
    const before = (await signals()).length;
    for (const token of [tiaToken, harness.world.ada.token, tiaToken]) {
      // oxlint-disable-next-line no-await-in-loop -- one read after another of one object
      refusedOf(await sign(file.referenceId, token));
    }
    const rung = (await signals()).slice(before);
    // Its kind alone: no file, client, person or key, not even as a digest.
    expect(rung).toEqual([{ kind: 'stored-file-changed', scope: '', weight: 1, event: null }]);
    expect(await markOf(file.referenceId)).not.toBeNull();
    // The mark tells the operator and decides nothing: the checked bytes back, the file opens.
    MEDIA_STORE.objects.set(file.key, PDF);
    expect((await sign(file.referenceId)).code).toBe('ok');
  },
);

/** Waits until `count` backends wait on a lock, those at the mark or, with `anywhere`, all. */
async function waitingAtTheMark(count: number, anywhere = false): Promise<void> {
  await vi.waitFor(async () => {
    const waiting = await harness.world.db.admin.execute(
      `select 1 from pg_stat_activity where datname = current_database()
        and wait_event_type = 'Lock' and ($1 or strpos(query, 'set found_changed_at') > 0)`,
      [anywhere],
    );
    expect(waiting).toHaveLength(count);
  }, 5000);
}
const holdScan = (referenceId: string) =>
  hold(harness.world.db.appUrl, harness.world.alpha, async (tx) => {
    await tx.query('select 1 from public.file_scans where reference_id = $1 for update', [
      referenceId,
    ]);
  });

test('two reads of one changed object at once are both refused and ring once', async () => {
  const file = await readyFile();
  MEDIA_STORE.objects.set(file.key, OTHER);
  const before = (await signals()).length;
  // One is at the mark and the other queued behind it, each on a connection of its own.
  const held = await holdScan(file.referenceId);
  const readers = [harness.world.ada.presented, tia.presented];
  const reads = readers.map((who) => signOwn(file.referenceId, who));
  try {
    await waitingAtTheMark(2, true);
  } finally {
    await held.letGo();
  }
  for (const answer of await Promise.all(reads))
    expect(answer).toMatchObject({ refused: true, code: 'REFERENCE_NOT_READY' });
  expect(await signals()).toHaveLength(before + 1);
});

test('two marks of one object on two connections, both before it is made, ring once', async () => {
  const { world } = harness;
  const file = await readyFile();
  const before = (await signals()).length;
  const held = await holdScan(file.referenceId);
  const racers = [1, 2].map(() => connect(world.db.appUrl, { source: 'reference-mark-racer' }));
  const marks = racers.map((own) =>
    own.withBusiness(world.alpha, (tx) => noteStoredFileChanged(tx, file.referenceId)),
  );
  try {
    await waitingAtTheMark(2);
  } finally {
    await held.letGo();
    await Promise.allSettled(marks);
    await Promise.all(racers.map((own) => own.close()));
  }
  await Promise.all(marks);
  expect(await signals()).toHaveLength(before + 1);
});

test('makes no mark where the signal cannot be written, and gives no link then either', async () => {
  const { admin } = harness.world.db;
  const file = await readyFile();
  MEDIA_STORE.objects.set(file.key, OTHER);
  const before = (await signals()).length;
  await admin.execute(
    `alter table ops.api_events add constraint made_up_fault
       check (kind <> 'stored-file-changed') not valid`,
  );
  try {
    const answer = await sign(file.referenceId);
    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect(answer.text).not.toContain('X-Amz');
    expect(await markOf(file.referenceId)).toBeNull();
  } finally {
    await admin.execute('alter table ops.api_events drop constraint made_up_fault');
  }
  refusedOf(await sign(file.referenceId));
  expect(await signals()).toHaveLength(before + 1);
  expect(await markOf(file.referenceId)).not.toBeNull();
});

test('rings again for a file that was put back, checked again and changed once more', async () => {
  const file = await readyFile();
  const before = (await signals()).length;
  MEDIA_STORE.objects.set(file.key, OTHER);
  refusedOf(await sign(file.referenceId));
  MEDIA_STORE.objects.set(file.key, PDF);
  await harness.world.db.admin.execute(`select ops.reopen_file_scan($1, $2, 'put back')`, [
    harness.world.alpha,
    file.referenceId,
  ]);
  expect(await markOf(file.referenceId)).toBeNull();
  // Not one byte while it is being checked again.
  refusedOf(await sign(file.referenceId));
  await scan(file.referenceId);
  expect((await sign(file.referenceId)).code).toBe('ok');
  expect(await signals()).toHaveLength(before + 1);
  MEDIA_STORE.objects.set(file.key, OTHER);
  refusedOf(await sign(file.referenceId));
  refusedOf(await sign(file.referenceId));
  expect(await signals()).toHaveLength(before + 2);
});

test('a store that does not answer is no changed file: nothing is marked and nobody is told', async () => {
  const file = await readyFile();
  const before = (await signals()).length;
  vi.spyOn(MEDIA_STORE, 'signRead').mockResolvedValueOnce({ refused: 'STORE_UNAVAILABLE' });
  expect((await sign(file.referenceId)).code).toBe('STORE_REFUSED');
  expect(await markOf(file.referenceId)).toBeNull();
  expect(await signals()).toHaveLength(before);
});

/** A submitted brand voice with three ready files, in the order a list gives them. */
async function submittedWithThree() {
  const clientId = await referenceClient();
  const files = [await readyFile(clientId), await readyFile(clientId), await readyFile(clientId)];
  const person = await clientPerson(clientId);
  await fill(clientId, READY_AT, person.actorId, 'CANARY-handoff');
  expect((await submit(clientId, { token: person.token })).status).toBe(200);
  const handOver = (): Promise<Answer> =>
    as('/questionnaire/handoff', { operationId: randomUUID(), clientId });
  return { files, handOver };
}

test('a hand-over leaves one changed file out by name and carries the answers and the others', async () => {
  const { files, handOver } = await submittedWithThree();
  const [first, changed, last] = files;
  MEDIA_STORE.objects.set(changed?.key ?? '', OTHER);
  const before = (await signals()).length;
  for (const answer of [await handOver(), await handOver()]) {
    expect(answer.status).toBe(200);
    const handoff = answer.body['handoff'] as Record<string, unknown>;
    expect(handoff['submission']).toHaveProperty('answers');
    expect(handoff['references']).toEqual(
      [first, last].map((file) => expect.objectContaining({ referenceId: file?.referenceId })),
    );
    expect(handoff['leftOut']).toEqual([
      {
        referenceId: changed?.referenceId,
        originalName: 'CANARY-private-reference.pdf',
        code: 'REFERENCE_NOT_READY',
        reason: CHANGED,
      },
    ]);
  }
  expect(await signals()).toHaveLength(before + 1);
});

test('a hand-over is refused whole, with no answers, when the store falls silent at the second file', async () => {
  const { handOver } = await submittedWithThree();
  const original = MEDIA_STORE.signRead.bind(MEDIA_STORE);
  const spy = vi.spyOn(MEDIA_STORE, 'signRead');
  spy.mockImplementationOnce(original).mockResolvedValueOnce({ refused: 'STORE_UNAVAILABLE' });
  const answer = await handOver();
  expect(spy).toHaveBeenCalledTimes(2);
  expect(answer.code).toBe('STORE_REFUSED');
  expect(answer.body).not.toHaveProperty('handoff');
  expect(answer.text).not.toMatch(/CANARY|X-Amz/u);
  // The store back, it goes through whole.
  spy.mockRestore();
  const again = await handOver();
  expect(again.body).toHaveProperty('handoff.leftOut', []);
  expect((again.body['handoff'] as Record<string, unknown>)['references']).toHaveLength(3);
});
