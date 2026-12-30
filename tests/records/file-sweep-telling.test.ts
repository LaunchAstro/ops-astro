// SPDX-License-Identifier: AGPL-3.0-only
//
// #4004: what a sweep tells the operator, once a day and by its kind alone: files still owed or
// not checked, and a scanner that is silent or has old signatures.

import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import {
  TOLD_WAITING,
  sweepFiles,
  type FileSweep,
} from '../../packages/core-commands/src/index.ts';
import { tellOfScanner } from '../../packages/core-commands/src/commands/file-scanner-alerts.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import { claimScan, landScan, openUploads } from '../support/file-scans.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import {
  NOTHING,
  admin,
  alpha,
  sweep,
  sweepWithoutStore,
  sweepUntil,
  waitingFile,
  refusedFile,
  readyFile,
  entries,
  statusOf,
  stoppedFor,
  dyingWhen,
  tellings,
  ageTellings,
  forgetTellings,
  whileAnotherTells,
  scannerSeen,
  scannerSignals,
} from './file-sweep-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);
afterEach(() => vi.restoreAllMocks());

test('what stays stuck is told once a day, by its kind alone, with or without a store', async () => {
  await forgetTellings();
  const file = await readyFile();
  await admin().execute(
    `update public.client_references
        set status = 'removing', scan_engine = null, scanned_at = null where id = $1`,
    [file.id],
  );
  await stoppedFor(file.id, '23 hours');
  expect(await sweep()).toMatchObject({ stuck: 0 });
  expect(await tellings()).toEqual({ signals: [], entries: [] });

  await stoppedFor(file.id, '25 hours');
  const signal = { kind: 'stored-file-stuck', scope: '', weight: 1, event: null };
  const once = { signals: [signal], entries: ['worker, no subject'] };
  await whileAnotherTells('stored-file-stuck', async () => {
    expect(await sweep()).toMatchObject({ stuck: 1 });
    expect(await tellings()).toEqual({ signals: [], entries: [] });
  });
  expect(await sweepWithoutStore()).toMatchObject({ stuck: 1 });
  expect(await sweep()).toMatchObject({ stuck: 1 });
  expect(await tellings()).toEqual(once);

  await ageTellings('23 hours');
  await sweep();
  expect(await tellings()).toEqual(once);
  await ageTellings('2 hours');
  await sweep();
  expect(await tellings()).toEqual({
    signals: [signal, signal],
    entries: [...once.entries, ...once.entries],
  });

  await admin().execute('delete from public.client_references where id = $1', [file.id]);
  await ageTellings('25 hours');
  expect(await sweep()).toMatchObject({ stuck: 0 });
  expect((await tellings()).signals).toHaveLength(2);
});

test('an audit entry that fails keeps no refused file at the store and silences no telling', async () => {
  await forgetTellings();
  const stuck = await readyFile();
  await admin().execute(
    `update public.client_references
        set status = 'removing', scan_engine = null, scanned_at = null where id = $1`,
    [stuck.id],
  );
  await stoppedFor(stuck.id, '25 hours');
  const refused = await refusedFile('virus');
  await dyingWhen(`new.command = 'reference.scan_refused'`, async () => {
    // The pass still says that it failed.
    await expect(sweep()).rejects.toThrow('FILE_SWEEP_DIED');
  });
  expect(MEDIA_STORE.objects.has(refused.key)).toBe(false);
  expect((await tellings()).signals).toHaveLength(1);
  // What failed is still owed, and paid by the next pass.
  expect(await entries(refused.id)).toEqual([]);
  await admin().execute('delete from public.client_references where id = $1', [stuck.id]);
  expect(await sweep()).toEqual({ ...NOTHING, audited: 1 });
  expect(await entries(refused.id)).toEqual(['reference.scan_refused by worker']);
});

test('a store that is silent to the end of the pass is still told of', async () => {
  await forgetTellings();
  const file = await refusedFile('virus');
  await sweepWithoutStore();
  await admin().execute(
    `update public.file_scans set landed_at = clock_timestamp() - interval '25 hours'
      where reference_id = $1`,
    [file.id],
  );
  const deadline = Date.now() + 2000;
  vi.spyOn(MEDIA_STORE, 'remove').mockImplementationOnce(async () => {
    await delay(deadline - Date.now() + 50);
    return false;
  });
  await expect(sweepUntil(deadline)).rejects.toThrow('deadline');
  expect((await tellings()).signals).toHaveLength(1);
  expect(await sweep()).toMatchObject({ objectsRemoved: 1 });
  expect(await sweep()).toEqual(NOTHING);
});

/** Its check asked for as long ago as `age`. */
const waitingFor = async (id: string, age: string): Promise<unknown> =>
  await admin().execute(
    `update public.file_scans set waiting_since = clock_timestamp() - $2::interval
      where reference_id = $1`,
    [id, age],
  );
const overdue = async () => await tellings('stored-file-waiting', TOLD_WAITING);
const OVERDUE = { kind: 'stored-file-waiting', scope: '', weight: 1, event: null };

test('a file not checked after an hour is told once a day, waiting or claimed', async () => {
  await forgetTellings();
  const file = await waitingFile();
  await waitingFor(file.id, '59 minutes');
  expect(await sweep()).toEqual(NOTHING);
  expect(await overdue()).toEqual({ signals: [], entries: [] });

  await waitingFor(file.id, '61 minutes');
  const once = { signals: [OVERDUE], entries: ['worker, no subject'] };
  await whileAnotherTells('stored-file-waiting', async () => {
    expect(await sweep()).toEqual({ ...NOTHING, waiting: 1 });
    expect(await overdue()).toEqual({ signals: [], entries: [] });
  });
  await sweepWithoutStore();
  await claimScan(admin(), alpha(), file.id);
  expect(await sweep()).toEqual({ ...NOTHING, waiting: 1 });
  expect(await overdue()).toEqual(once);
  await ageTellings('25 hours');
  await sweep();
  expect((await overdue()).signals).toEqual([OVERDUE, OVERDUE]);
  await admin().execute(`update public.client_references set status = 'removing' where id = $1`, [
    file.id,
  ]);
  // Its scan's row still stands, but nobody waits for the check of a file being removed.
  expect(await sweep()).toEqual(NOTHING);
  await admin().execute('delete from public.client_references where id = $1', [file.id]);
});

test('a file landed in time is not told of, and one put off again and again is', async () => {
  await forgetTellings();
  const landed = await waitingFile();
  await waitingFor(landed.id, '50 minutes');
  await landScan(admin(), alpha(), landed.id);
  await waitingFor(landed.id, '3 hours');
  expect(await sweep()).toEqual({ ...NOTHING, audited: 1 });
  expect((await overdue()).signals).toEqual([]);

  const file = await waitingFile();
  await waitingFor(file.id, '61 minutes');
  for (let time = 0; time < 6; time += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one try after another
    const claimed = await claimScan(admin(), alpha(), file.id);
    // oxlint-disable-next-line no-await-in-loop -- one try after another
    await admin().execute(`select ops.defer_file_scan($1, $2, $3, 'time_out')`, [
      alpha(),
      claimed.scan,
      claimed.claim,
    ]);
  }
  expect(await statusOf(file.id)).toBe('waiting');
  expect(await sweep()).toEqual({ ...NOTHING, waiting: 1 });
  expect((await overdue()).signals).toEqual([OVERDUE]);
  await landScan(admin(), alpha(), file.id);
  expect(await sweep()).toEqual({ ...NOTHING, audited: 1 });
});

test('a removal told of as stuck does not silence a file that waits the same day', async () => {
  await forgetTellings();
  const stuck = await readyFile();
  await admin().execute(
    `update public.client_references
        set status = 'removing', scan_engine = null, scanned_at = null where id = $1`,
    [stuck.id],
  );
  await stoppedFor(stuck.id, '25 hours');
  expect(await sweep()).toMatchObject({ stuck: 1, waiting: 0 });
  const file = await waitingFile();
  await waitingFor(file.id, '61 minutes');
  expect(await sweep()).toMatchObject({ stuck: 1, waiting: 1 });
  expect((await tellings()).signals).toHaveLength(1);
  expect((await overdue()).signals).toEqual([OVERDUE]);
  await landScan(admin(), alpha(), file.id);
  await admin().execute('delete from public.client_references where id = $1', [stuck.id]);
  await sweep();
});

const SILENT = 'file-scanner-silent';
const OLD = 'file-scanner-signatures-old';

const untoldScanner = async (): Promise<void> => {
  await admin().execute(
    'update ops.file_scanner set silence_told_at = null, signatures_told_at = null',
  );
  await admin().execute(`delete from ops.api_events where kind like 'file-scanner-%'`);
};

/** Nobody has seen or told of the scanner, and uploads are off: as installed. The world, as it was. */
async function withFreshScanner(work: () => Promise<void>): Promise<void> {
  await admin().execute(`select ops.set_file_uploads(false, 'test operator', null)`);
  await scannerSeen(null, null);
  await untoldScanner();
  try {
    await work();
  } finally {
    await openUploads(admin());
    await untoldScanner();
  }
}

const sweepBravo = async (): Promise<FileSweep> =>
  await sweepFiles(harness.world.db.app, harness.world.bravo, MEDIA_STORE);

/** How long ago the scanner, and its signatures, were seen. */
type Ago = readonly [seen: string, signatures: string];
interface Signal {
  readonly kind: string;
  readonly under: Ago;
  readonly over: Ago;
}

test.each<Signal>([
  { kind: SILENT, under: ['14 minutes', '1 hour'], over: ['16 minutes', '1 hour'] },
  { kind: OLD, under: ['1 minute', '23 hours'], over: ['1 minute', '25 hours'] },
])('$kind is told once for the installation, and again after a recovery', async (row) => {
  await withFreshScanner(async () => {
    await scannerSeen(...row.under);
    await sweep();
    expect(await scannerSignals()).toEqual([]);

    await scannerSeen(...row.over);
    // Another business's pass has told and is not over: this one waits for it, and finds it told.
    const { appUrl } = harness.world.db;
    const telling = await hold(appUrl, harness.world.bravo, tellOfScanner);
    const second = sweepUntil(Date.now() + 5000);
    try {
      await waitingOn(admin(), 'transactionid', 'update ops.file_scanner');
    } finally {
      await telling.letGo();
    }
    await second;
    await sweepBravo();
    await sweep();
    expect(await scannerSignals()).toEqual([row.kind]);

    await scannerSeen(...row.under);
    await sweepBravo();
    await scannerSeen(...row.over);
    await sweep();
    expect(await scannerSignals()).toEqual([row.kind, row.kind]);

    // While it lasts, a day later.
    await admin().execute(
      `update ops.file_scanner set silence_told_at = silence_told_at - interval '25 hours',
              signatures_told_at = signatures_told_at - interval '25 hours'`,
    );
    await sweep();
    await sweepBravo();
    expect(await scannerSignals()).toEqual([row.kind, row.kind, row.kind]);
  });
});

test('a scanner never seen is silent only once uploads are on', async () => {
  await withFreshScanner(async () => {
    await sweep();
    expect(await scannerSignals()).toEqual([]);
    await openUploads(admin());
    await scannerSeen(null, null);
    await sweep();
    expect(await scannerSignals()).toEqual([SILENT]);
  });
});
