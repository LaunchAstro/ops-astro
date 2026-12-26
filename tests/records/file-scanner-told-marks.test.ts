// SPDX-License-Identifier: AGPL-3.0-only
//
// When the operator was last told that the file scanner is silent, or that its signatures are old
// (#4004, 20261226030000): two marks on the scanner's one row, the application's to write, so one
// silence rings once. All else on the row is the heartbeat's, which leaves the marks alone.
//
// Red without the grant on the two columns, and with one on the whole row.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { openScanWorld, type ScanWorld } from './file-scan-world.ts';

const denied = { code: '42501', message: expect.stringContaining('permission denied') };
const TOLD = `update ops.file_scanner
    set silence_told_at = '2026-12-01T00:00:00Z', signatures_told_at = '2026-12-02T00:00:00Z'`;

// eslint-disable-next-line max-lines-per-function -- one row's cases, on one database
describe.skipIf(databaseUrlFromEnvironment() === undefined)("the scanner's told marks", () => {
  let world: ScanWorld;
  beforeAll(async () => {
    world = await openScanWorld('fst');
  });
  afterAll(async () => {
    await world?.close();
  });

  const app = async (text: string): Promise<readonly unknown[]> =>
    await world.db.app.withBusiness(world.alpha.business, (tx) => tx.query(text));
  const row = async (): Promise<Record<string, unknown> | undefined> =>
    (await world.db.admin.execute<Record<string, unknown>>('select * from ops.file_scanner'))[0];

  it('are empty as installed, and the application writes and empties both', async () => {
    expect(await row()).toMatchObject({ silence_told_at: null, signatures_told_at: null });
    await app(TOLD);
    expect(await row()).toMatchObject({
      silence_told_at: new Date('2026-12-01T00:00:00Z'),
      signatures_told_at: new Date('2026-12-02T00:00:00Z'),
    });
    await app('update ops.file_scanner set silence_told_at = null, signatures_told_at = null');
    expect(await row()).toMatchObject({ silence_told_at: null, signatures_told_at: null });
  });

  it.each([
    'update ops.file_scanner set seen_at = now()',
    'update ops.file_scanner set signatures_at = now()',
    `update ops.file_scanner set engine = 'another'`,
    'update ops.file_scanner set self_test_at = now(), self_test_good = true',
    'update ops.file_scanner set self_test_good = true',
    'insert into ops.file_scanner (singleton) values (true)',
    'delete from ops.file_scanner',
  ])('leave the application nothing else to change: %s', async (text) => {
    const before = await row();
    await expect(app(text)).rejects.toMatchObject(denied);
    expect(await row()).toEqual(before);
  });

  it("are not the scanner's to write, and its heartbeat changes neither", async () => {
    await expect(world.scanner.execute(TOLD)).rejects.toMatchObject(denied);
    await app(TOLD);
    const beat = 'select ops.file_scanner_beat($1, clock_timestamp(), $2)';
    for (const selfTest of [null, true, false])
      // oxlint-disable-next-line no-await-in-loop -- one heartbeat after another
      await world.scanner.execute(beat, ['made-up engine', selfTest]);
    expect(await row()).toMatchObject({
      seen_at: expect.any(Date),
      self_test_good: false,
      silence_told_at: new Date('2026-12-01T00:00:00Z'),
      signatures_told_at: new Date('2026-12-02T00:00:00Z'),
    });
  });
});
