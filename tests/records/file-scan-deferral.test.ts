// SPDX-License-Identifier: AGPL-3.0-only
//
// A scan that could not be made (#4004, 20261226030000): it is tried again, a
// little later each time and never clean by that, and ends only when the store
// says five times that it has no such file. Beside it, what each call of the
// scanner leaves behind: the business that stood before, and one heartbeat.
//
// Red on main: there is no scan to put off and no heartbeat.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  claimedReference,
  dueNow,
  openScanWorld,
  scannerCalls,
  setScansAside,
  stored,
  waitingReference,
  type ScanWorld,
} from './file-scan-world.ts';

const serverUrl = databaseUrlFromEnvironment();

// eslint-disable-next-line max-lines-per-function -- one scan's cases, on one database
describe.skipIf(serverUrl === undefined)('a scan that could not be made', () => {
  let world: ScanWorld;
  let business: string;
  let calls: ReturnType<typeof scannerCalls>;

  beforeAll(async () => {
    world = await openScanWorld('fsd');
    business = world.alpha.business;
    calls = scannerCalls(world);
  });
  beforeEach(async () => {
    await setScansAside(world);
  });
  afterAll(async () => {
    await world?.close();
  });

  /** The scan is due, is claimed, and is put off: what it says, and the claim it gave up. */
  const tryOnce = async (id: string, reason: string | null) => {
    await dueNow(world, id);
    const taken = await calls.claim(business);
    const [scan, claim] = [String(taken?.['scan']), String(taken?.['claim'])];
    return { scan, claim, deferred: await calls.defer(business, scan, claim, reason) };
  };

  it('is tried again after 1, 5 and 15 minutes, then every hour, for as long as it takes', async () => {
    const id = await waitingReference(world);
    const minutes: number[] = [];
    const words = ['time_out', 'link_lost', 'engine_gone', 'other', 'time_out', 'other', 'other'];
    for (const reason of words) {
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      const { scan, claim, deferred } = await tryOnce(id, reason);
      expect(deferred).toBe(true);
      // The claim went with it: neither a verdict nor a second word lands under it.
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      expect(await calls.land({ business, scan, claim })).toBe(false);
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      expect(await calls.defer(business, scan, claim, reason)).toBe(false);
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      const [row] = await world.db.admin.execute<{ wait: number }>(
        `select round(extract(epoch from next_at - clock_timestamp()) / 60)::int as wait
           from public.file_scans where reference_id = $1 and state = 'waiting'`,
        [id],
      );
      minutes.push(Number(row?.wait));
    }
    expect(minutes).toEqual([1, 5, 15, 60, 60, 60, 60]);
    expect((await stored(world, id)).reference?.status).toBe('waiting');
  });

  it('takes no reason but its five words', async () => {
    const call = await claimedReference(world);
    const before = await stored(world, call.id);
    for (const reason of [null, '', 'ABSENT', 'absent ', 'the engine said: no'])
      // oxlint-disable-next-line no-await-in-loop -- one word after another
      expect(await calls.defer(business, call.scan, call.claim, reason), String(reason)).toBe(
        false,
      );
    expect(await stored(world, call.id)).toEqual(before);
    expect(await calls.defer(business, call.scan, call.claim, 'other')).toBe(true);
  });

  it('ends a file the store does not have at the fifth time, and counts no other failure', async () => {
    const id = await waitingReference(world);
    // A claim that lapses without a word adds nothing to the count.
    await dueNow(world, id);
    await calls.claim(business);
    const states: unknown[] = [];
    const words = ['absent', 'time_out', 'absent', 'absent', 'link_lost', 'absent', 'absent'];
    for (const reason of words) {
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      expect((await tryOnce(id, reason)).deferred).toBe(true);
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      states.push((await stored(world, id)).reference?.status);
    }
    expect(states).toEqual([...Array.from({ length: 6 }, () => 'waiting'), 'refused']);
    const { reference, scans } = await stored(world, id);
    expect(reference).toMatchObject({ refusal: 'missing', scan_engine: null });
    expect(scans[0]).toMatchObject({ state: 'refused', refusal: 'missing', claim: null });
    await dueNow(world, id);
    expect(await calls.claim(business)).toBeUndefined();
  });

  it('leaves the business that stood before each call standing', async () => {
    const { scan, claim } = await claimedReference(world);
    const stands = await world.scanner.transaction(async (execute) => {
      const set = async (): Promise<unknown> =>
        (await execute(`select current_setting('app.business_id', true) as business`))[0];
      await execute(`select set_config('app.business_id', $1, true)`, [world.bravo.business]);
      await execute('select * from ops.claim_file_scan($1)', [business]);
      const seen = [await set()];
      await execute(`select ops.defer_file_scan($1, $2, $3, 'other')`, [
        business,
        scan,
        randomUUID(),
      ]);
      seen.push(await set());
      await execute(
        `select ops.land_file_scan($1, $2, $3, 'refused', 'virus', null, null, null, null, null)`,
        [business, scan, claim],
      );
      return [...seen, await set()];
    });
    const same = { business: world.bravo.business };
    expect(stands).toEqual([same, same, same]);
  });

  it('keeps one heartbeat, its self-test only when one was made', async () => {
    const beat = async (engine: string | null, test: boolean | null): Promise<unknown> =>
      (
        await world.scanner.execute<{ kept: boolean }>(
          'select ops.file_scanner_beat($1, clock_timestamp(), $2) as kept',
          [engine, test],
        )
      )[0]?.kept;
    const read = async (): Promise<Record<string, unknown> | undefined> =>
      await world.db.app.withBusiness(
        business,
        async (tx) =>
          (await tx.query<Record<string, unknown>>('select * from ops.file_scanner'))[0],
      );
    expect(await beat(null, true)).toBe(false);
    expect(await read()).toMatchObject({ seen_at: null, engine: null, self_test_at: null });
    expect(await beat('engine 1', false)).toBe(true);
    const failed = await read();
    expect(failed).toMatchObject({ engine: 'engine 1', self_test_good: false });
    expect(await beat('engine 2', null)).toBe(true);
    const later = await read();
    expect(later).toMatchObject({
      engine: 'engine 2',
      self_test_good: false,
      self_test_at: failed?.['self_test_at'],
    });
    expect(Number(later?.['seen_at'])).toBeGreaterThan(Number(failed?.['seen_at']));
  });
});
