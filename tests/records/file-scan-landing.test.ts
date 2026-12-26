// SPDX-License-Identifier: AGPL-3.0-only
//
// What the file scanner may do to a waiting reference (#4004, 20261226030000):
// take the oldest scan that is due and land one verdict on it, or put it off
// (file-scan-deferral). Every call goes over the scanner's own login. A file is
// clean only for the very bytes that were declared, under the live claim, once.
//
// Red on main: there is no scan row, no claim and no function to land one.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  BYTES,
  claimedReference,
  DIGEST,
  dueNow,
  openScanWorld,
  removing,
  scannerCalls,
  setScansAside,
  stored,
  waitingReference,
  type Landing,
  type ScanWorld,
} from './file-scan-world.ts';

const serverUrl = databaseUrlFromEnvironment();
const denied = { code: '42501', message: expect.stringContaining('permission denied') };

// eslint-disable-next-line max-lines-per-function -- one scan's cases, on one database
describe.skipIf(serverUrl === undefined)('a verdict on a waiting file', () => {
  let world: ScanWorld;
  let business: string;
  let calls: ReturnType<typeof scannerCalls>;

  beforeAll(async () => {
    world = await openScanWorld('fsl');
    business = world.alpha.business;
    calls = scannerCalls(world);
  });
  beforeEach(async () => {
    await setScansAside(world);
  });
  afterAll(async () => {
    await world?.close();
  });

  it('makes one scan for each reference that is whole, equal to it', async () => {
    const id = await waitingReference(world);
    const { reference, scans } = await stored(world, id);
    const [row] = await world.db.admin.execute<Record<string, unknown>>(
      'select object_key, declared_bytes, declared_digest from public.client_references where id = $1',
      [id],
    );
    expect(reference?.status).toBe('waiting');
    expect(scans).toEqual([
      expect.objectContaining({
        business_id: business,
        reference_id: id,
        object_key: row?.['object_key'],
        bytes: row?.['declared_bytes'],
        digest: row?.['declared_digest'],
        state: 'waiting',
        claim: null,
        attempts: 0,
        seen_tag: null,
        landed_at: null,
      }),
    ]);
  });

  it('knows since when a file waits, whatever is noted on it meanwhile', async () => {
    const before = Date.now();
    const id = await waitingReference(world);
    const since = async (): Promise<number> =>
      Number((await stored(world, id)).scans[0]?.['waiting_since']);
    const started = await since();
    // Within a minute of this clock: two machines' clocks may differ a little.
    expect(Math.abs(started - before)).toBeLessThan(60_000);
    await world.db.app.withBusiness(business, (tx) =>
      tx.query(
        `update public.client_references set likes = 'The tone', updated_at = clock_timestamp()
          where business_id = $1 and id = $2`,
        [business, id],
      ),
    );
    expect(await since()).toBe(started);
  });

  it('gives the application three times to stamp on a scan, and nothing else to write', async () => {
    const id = await waitingReference(world);
    const app = async (text: string): Promise<number> =>
      await world.db.app.withBusiness(
        business,
        async (tx) => (await tx.query(`${text} returning 1`, [id])).length,
      );
    await expect(
      app(`insert into public.file_scans (business_id, reference_id, object_key, bytes, digest)
           select business_id, id, object_key, 1, declared_digest
             from public.client_references where id = $1`),
    ).rejects.toMatchObject(denied);
    for (const set of [
      `digest = 'sha256:' || repeat('b', 64)`,
      'bytes = 1',
      'claim = gen_random_uuid()',
      `state = 'clean'`,
      `seen_tag = 'x'`,
      'next_at = now()',
      'landed_at = now()',
      'absences = 5',
      `refusal = 'missing'`,
      'waiting_since = now()',
    ])
      // oxlint-disable-next-line no-await-in-loop -- one column after another
      await expect(
        app(`update public.file_scans set ${set} where reference_id = $1`),
        set,
      ).rejects.toMatchObject(denied);
    await expect(
      app('delete from public.file_scans where reference_id = $1'),
    ).rejects.toMatchObject(denied);
    expect(
      await app(
        `update public.file_scans set object_removed_at = now(), audited_at = now(),
           found_changed_at = now() where reference_id = $1`,
      ),
    ).toBe(1);
    const other = await world.db.app.withBusiness(world.bravo.business, (tx) =>
      tx.query('select 1 from public.file_scans where reference_id = $1', [id]),
    );
    expect(other).toEqual([]);
  });

  it('takes the oldest scan that is due, in the business asked for, and each one once', async () => {
    const [first, second] = [await waitingReference(world), await waitingReference(world)];
    const theirs = await waitingReference(world, world.bravo);
    const one = await calls.claim(business);
    const two = await calls.claim(business);
    const { scans } = await stored(world, first);
    expect(one).toEqual({
      scan: scans[0]?.['id'],
      claim: scans[0]?.['claim'],
      object_key: scans[0]?.['object_key'],
      bytes: String(BYTES),
      digest: DIGEST,
    });
    expect(scans[0]).toMatchObject({ state: 'claimed', attempts: 1 });
    expect((await stored(world, second)).scans[0]?.['id']).toBe(two?.['scan']);
    expect(two?.['claim']).not.toBe(one?.['claim']);
    expect(await calls.claim(business)).toBeUndefined();
    expect((await stored(world, theirs)).scans[0]?.['state']).toBe('waiting');
    expect(await calls.claim(randomUUID())).toBeUndefined();
  });

  it('passes over a scan another call is taking, and one whose file is being removed', async () => {
    const [held, next, going] = [
      await waitingReference(world),
      await waitingReference(world),
      await waitingReference(world),
    ];
    const free = (await stored(world, next)).scans[0]?.['id'];
    await world.db.app.withBusiness(business, async (tx) => {
      await removing(tx, going);
    });
    await world.db.app.withBusiness(business, async (tx) => {
      await tx.query('select 1 from public.file_scans where reference_id = $1 for update', [held]);
      expect((await calls.claim(business))?.['scan']).toBe(free);
      expect(await calls.claim(business)).toBeUndefined();
    });
  });

  it('lands a clean verdict once, keeping what was seen', async () => {
    const call = await claimedReference(world);
    expect(await calls.land({ ...call, tag: 'the-tag' })).toBe(true);
    const after = await stored(world, call.id);
    expect(after.reference).toMatchObject({
      status: 'ready',
      refusal: null,
      scan_engine: 'made-up engine',
      scanned_at: expect.any(Date),
    });
    expect(after.scans).toEqual([
      expect.objectContaining({
        state: 'clean',
        claim: null,
        claimed_at: null,
        refusal: null,
        engine: 'made-up engine',
        signatures_at: expect.any(Date),
        seen_bytes: String(BYTES),
        seen_digest: DIGEST,
        seen_tag: 'the-tag',
        landed_at: expect.any(Date),
        audited_at: null,
      }),
    ]);
    expect(await calls.land({ ...call, tag: 'another' })).toBe(false);
    expect(await calls.land({ ...call, verdict: 'refused', reason: 'virus' })).toBe(false);
    expect(await stored(world, call.id)).toEqual(after);
  });

  const NOT_CLEAN: Readonly<Record<string, Partial<Landing>>> = {
    'no tag': { tag: null },
    'an empty tag': { tag: '' },
    'a blank tag': { tag: '  ' },
    'a tag in its quotes': { tag: '"seen"' },
    'a weak tag': { tag: 'W/seen' },
    'a tag of 129 letters': { tag: 'a'.repeat(129) },
    'another digest': { digest: `sha256:${'b'.repeat(64)}` },
    'no digest': { digest: null },
    'another length': { bytes: BYTES + 1 },
    'no length': { bytes: null },
    'signatures 48 hours old': { signaturesHours: 48 },
    'signatures of the next hour': { signaturesHours: -1 },
    'no engine': { engine: null },
    'a blank engine': { engine: ' ' },
    'a reason beside it': { reason: 'virus' },
    'another claim': { claim: randomUUID() },
    'a verdict nobody knows': { verdict: 'fine' },
  };
  it.each(Object.entries(NOT_CLEAN))('lands nothing as clean with %s', async (_, changed) => {
    const call = await claimedReference(world);
    const before = await stored(world, call.id);
    expect(await calls.land({ ...call, ...changed })).toBe(false);
    expect(await stored(world, call.id)).toEqual(before);
    // The control: the same call without the change lands.
    expect(await calls.land(call)).toBe(true);
  });

  it('lands nothing for another business, under a lapsed claim, or once a removal began', async () => {
    const call = await claimedReference(world);
    const before = await stored(world, call.id);
    expect(await calls.land({ ...call, business: world.bravo.business })).toBe(false);
    expect(await stored(world, call.id)).toEqual(before);

    // The ten minutes are over: the scan is due again, and only its new claim lands.
    await dueNow(world, call.id);
    expect(await calls.land(call)).toBe(false);
    const again = await calls.claim(business);
    expect(again).toMatchObject({ scan: call.scan });
    expect(again?.['claim']).not.toBe(call.claim);
    expect(await calls.land(call)).toBe(false);
    await world.db.app.withBusiness(business, (tx) => removing(tx, call.id));
    const going = await stored(world, call.id);
    expect(await calls.land({ ...call, claim: String(again?.['claim']) })).toBe(false);
    expect(await calls.defer(business, call.scan, String(again?.['claim']), 'absent')).toBe(false);
    expect(await stored(world, call.id)).toEqual(going);
    expect(going.reference?.status).toBe('removing');
  });

  it.each(['digest', 'bytes'] as const)(
    "judges clean against the reference and the scan's own %s alike",
    async (column) => {
      const call = await claimedReference(world);
      await world.db.admin.execute(
        `update public.file_scans set ${column === 'bytes' ? 'bytes = 1' : `digest = 'sha256:' || repeat('b', 64)`}
          where reference_id = $1`,
        [call.id],
      );
      expect(await calls.land(call)).toBe(false);
      const changed = column === 'bytes' ? { bytes: 1 } : { digest: `sha256:${'b'.repeat(64)}` };
      expect(await calls.land({ ...call, ...changed })).toBe(false);
      expect((await stored(world, call.id)).reference?.status).toBe('waiting');
    },
  );

  it('refuses a file for the three reasons a scanner may give, and for no other', async () => {
    for (const reason of ['virus', 'unreadable', 'mismatch']) {
      // oxlint-disable-next-line no-await-in-loop -- one reason after another
      const call = await claimedReference(world);
      // oxlint-disable-next-line no-await-in-loop -- one reason after another
      expect(await calls.land({ ...call, verdict: 'refused', reason, digest: null })).toBe(true);
      // oxlint-disable-next-line no-await-in-loop -- one reason after another
      const { reference, scans } = await stored(world, call.id);
      expect(reference).toMatchObject({ status: 'refused', refusal: reason, scan_engine: null });
      expect(scans[0]).toMatchObject({ state: 'refused', refusal: reason, claim: null });
    }
    const call = await claimedReference(world);
    const before = await stored(world, call.id);
    expect(await calls.land({ ...call, verdict: 'refused' })).toBe(false);
    expect(await calls.land({ ...call, verdict: 'refused', reason: 'missing' })).toBe(false);
    expect(await calls.land({ ...call, verdict: 'refused', reason: 'other' })).toBe(false);
    expect(await stored(world, call.id)).toEqual(before);
  });
});
