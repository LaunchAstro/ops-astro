// SPDX-License-Identifier: AGPL-3.0-only
//
// A file that was put back from a copy is checked again (#4004,
// 20261226030000): the database's owner alone opens its scan, by hand, and a
// receipt keeps the verdict that stood before. A file that was judged never
// gets a second way in.
//
// Red on main: there is no scan to open again.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claimScan, landScan } from '../support/file-scans.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  DIGEST,
  openScanWorld,
  referenceIn,
  removing,
  scannerCalls,
  stored,
  type ScanWorld,
} from './file-scan-world.ts';

const serverUrl = databaseUrlFromEnvironment();
const REOPEN = 'select ops.reopen_file_scan($1, $2, $3) as answer';
const SCAN_EMPTIED = {
  state: 'waiting',
  claim: null,
  claimed_at: null,
  attempts: 0,
  absences: 0,
  refusal: null,
  engine: null,
  signatures_at: null,
  seen_bytes: null,
  seen_digest: null,
  seen_tag: null,
  landed_at: null,
  object_removed_at: null,
  audited_at: null,
  found_changed_at: null,
};

// eslint-disable-next-line max-lines-per-function -- one step's cases, on one database
describe.skipIf(serverUrl === undefined)('a file that is checked again', () => {
  let world: ScanWorld;
  let business: string;

  beforeAll(async () => {
    world = await openScanWorld('fso');
    business = world.alpha.business;
  });
  afterAll(async () => {
    await world?.close();
  });

  const reopen = async (id: string, reason: string | null = 'put back'): Promise<unknown> =>
    (await world.db.admin.execute<{ answer: unknown }>(REOPEN, [business, id, reason]))[0]?.answer;
  const receipts = async (id: string): Promise<readonly Record<string, unknown>[]> =>
    await world.db.admin.execute<Record<string, unknown>>(
      'select * from ops.file_scan_reopenings where reference_id = $1 order by reopened_at',
      [id],
    );

  it('opens a ready file again, emptying the scan and keeping the old verdict in one receipt', async () => {
    const id = await referenceIn(world, 'ready');
    const { scans } = await stored(world, id);
    const before = scans[0] ?? {};
    // The old verdict's audit entry was written, and the object was noted as gone.
    await world.db.app.withBusiness(business, (tx) =>
      tx.query(
        `update public.file_scans set audited_at = now(), object_removed_at = now(),
           found_changed_at = now() where reference_id = $1`,
        [id],
      ),
    );
    expect(await reopen(id)).toBe('reopened');
    const after = await stored(world, id);
    expect(after.reference).toMatchObject({
      status: 'waiting',
      refusal: null,
      scan_engine: null,
      scanned_at: null,
    });
    expect(after.scans).toEqual([
      expect.objectContaining({ id: before['id'], digest: DIGEST, ...SCAN_EMPTIED }),
    ]);
    expect(Number(after.scans[0]?.['waiting_since'])).toBeGreaterThan(
      Number(before['waiting_since']),
    );
    const [name] = await world.db.admin.execute<{ name: string }>('select session_user as name');
    expect(await receipts(id)).toEqual([
      expect.objectContaining({
        business_id: business,
        scan_id: before['id'],
        reopened_by: name?.name,
        reopened_at: expect.any(Date),
        reason: 'put back',
        was_state: 'clean',
        was_refusal: null,
        was_engine: before['engine'],
        was_signatures_at: before['signatures_at'],
        was_seen_bytes: before['seen_bytes'],
        was_seen_digest: before['seen_digest'],
        was_seen_tag: before['seen_tag'],
        was_landed_at: before['landed_at'],
        was_audited_at: expect.any(Date),
        audited_at: null,
      }),
    ]);
  });

  it('opens a file the store had lost again, its audit entry still owed on the receipt', async () => {
    const id = await referenceIn(world, 'refused: missing');
    expect(await reopen(id)).toBe('reopened');
    const { reference, scans } = await stored(world, id);
    expect(reference).toMatchObject({ status: 'waiting', refusal: null });
    expect(scans).toEqual([expect.objectContaining(SCAN_EMPTIED)]);
    expect(await receipts(id)).toEqual([
      expect.objectContaining({
        was_state: 'refused',
        was_refusal: 'missing',
        was_landed_at: expect.any(Date),
        was_audited_at: null,
      }),
    ]);
  });

  it('lets a missing file that was put back count its absences afresh, then land clean', async () => {
    const id = await referenceIn(world, 'refused: missing');
    await reopen(id);
    // One more absence is the first of five again, not the sixth that would end it.
    const once = await claimScan(world.db.admin, business, id);
    expect(await scannerCalls(world).defer(business, once.scan, once.claim, 'absent')).toBe(true);
    const waiting = await stored(world, id);
    expect(waiting.reference).toMatchObject({ status: 'waiting', refusal: null });
    expect(waiting.scans[0]).toMatchObject({ state: 'waiting', absences: 1, refusal: null });
    await landScan(world.db.admin, business, id);
    const { reference, scans } = await stored(world, id);
    expect(reference).toMatchObject({ status: 'ready', refusal: null });
    expect(scans[0]).toMatchObject({ state: 'clean', refusal: null, digest: DIGEST });
  });

  it('says a waiting file is being checked anyway, and changes nothing', async () => {
    const id = await referenceIn(world, 'waiting');
    const before = await stored(world, id);
    expect(await reopen(id)).toBe('waiting');
    expect(await stored(world, id)).toEqual(before);
    expect(await receipts(id)).toEqual([]);
  });

  it.each([
    'refused: virus',
    'refused: unreadable',
    'refused: mismatch',
    'pending',
    'removing',
  ] as const)('gives a file that is %s no second way in', async (state) => {
    const id = await referenceIn(world, state);
    const before = await stored(world, id);
    await expect(reopen(id)).rejects.toMatchObject({
      code: '55000',
      message: expect.stringContaining('is not checked again'),
    });
    expect(await stored(world, id)).toEqual(before);
    expect(await receipts(id)).toEqual([]);
  });

  it('knows no file of another business, and does nothing without a reason', async () => {
    const theirs = await referenceIn(world, 'ready', world.bravo);
    const before = await stored(world, theirs);
    await expect(reopen(theirs)).rejects.toMatchObject({ code: 'P0002' });
    await expect(reopen(randomUUID())).rejects.toMatchObject({ code: 'P0002' });
    expect(await stored(world, theirs)).toEqual(before);
    const ours = await referenceIn(world, 'ready');
    expect(await reopen(ours, ' ')).toBeNull();
    expect(await reopen(ours, null)).toBeNull();
    expect((await stored(world, ours)).reference?.status).toBe('ready');
  });

  it('checks the bytes that were put back like any others, and keeps their new tag', async () => {
    const calls = scannerCalls(world);
    const id = await referenceIn(world, 'ready');
    const other = await referenceIn(world, 'ready');
    expect([await reopen(id), await reopen(other)]).toEqual(['reopened', 'reopened']);
    await landScan(world.db.admin, business, id, 'clean', 'tag-of-the-restored-object');
    const { reference, scans } = await stored(world, id);
    expect(reference?.status).toBe('ready');
    expect(scans[0]).toMatchObject({ state: 'clean', seen_tag: 'tag-of-the-restored-object' });

    // Other bytes were put back: clean is not to be had, and mismatch is.
    const { scan, claim } = await claimScan(world.db.admin, business, other);
    const digest = `sha256:${'c'.repeat(64)}`;
    expect(await calls.land({ business, scan, claim, digest })).toBe(false);
    expect(
      await calls.land({ business, scan, claim, digest, verdict: 'refused', reason: 'mismatch' }),
    ).toBe(true);
    expect((await stored(world, other)).reference).toMatchObject({
      status: 'refused',
      refusal: 'mismatch',
    });
  });

  it('keeps the receipt when the reference is gone, for the application to stamp and no more', async () => {
    const id = await referenceIn(world, 'ready');
    await reopen(id);
    await world.db.app.withBusiness(business, async (tx) => {
      await removing(tx, id);
      await tx.query('delete from public.client_references where business_id = $1 and id = $2', [
        business,
        id,
      ]);
    });
    const app = async (text: string, of = business): Promise<number> =>
      await world.db.app.withBusiness(of, async (tx) => (await tx.query(text, [id])).length);
    const mine = 'where reference_id = $1 returning 1';
    expect(await app('select 1 from ops.file_scan_reopenings where reference_id = $1')).toBe(1);
    expect(
      await app(
        'select 1 from ops.file_scan_reopenings where reference_id = $1',
        world.bravo.business,
      ),
    ).toBe(0);
    expect(
      await app(
        `update ops.file_scan_reopenings set was_audited_at = now(), audited_at = now() ${mine}`,
      ),
    ).toBe(1);
    for (const text of [
      `update ops.file_scan_reopenings set reason = 'another' ${mine}`,
      `update ops.file_scan_reopenings set was_state = 'clean' ${mine}`,
      `delete from ops.file_scan_reopenings ${mine}`,
    ])
      // oxlint-disable-next-line no-await-in-loop -- one statement after another
      await expect(app(text), text).rejects.toMatchObject({ code: '42501' });
  });

  it('is the step of nobody but the owner', async () => {
    const id = await referenceIn(world, 'ready');
    const before = await stored(world, id);
    const refused = { code: '42501', message: expect.stringContaining('permission denied') };
    const parameters = [business, id, 'by another'];
    await expect(
      world.db.app.withBusiness(business, (tx) => tx.query(REOPEN, parameters)),
    ).rejects.toMatchObject(refused);
    await expect(
      world.mail.withBusiness(business, (tx) => tx.query(REOPEN, parameters)),
    ).rejects.toMatchObject(refused);
    await expect(world.scanner.execute(REOPEN, parameters)).rejects.toMatchObject(refused);
    expect(await stored(world, id)).toEqual(before);
  });
});
