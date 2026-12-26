// SPDX-License-Identifier: AGPL-3.0-only
//
// The mark that a checked file was found changed at the store (#4004,
// 20261226030000, `file_scan_found_changed`). It is what makes the operator's
// alert ring once for one object, so the database holds it: made once, from
// empty, at its own time whatever is sent; never moved and never emptied, but by
// a reopening. What the read does with it is `client-references-changed-object`.
//
// Red without the trigger: the application's own update moves and empties it.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { openScanWorld, referenceIn, stored, type ScanWorld } from './file-scan-world.ts';

const held = { code: '23514', message: 'file_scans: this mark is made once' };
const LONG_AGO = '2020-01-01T00:00:00Z';

// eslint-disable-next-line max-lines-per-function -- one mark's cases, on one database
describe.skipIf(databaseUrlFromEnvironment() === undefined)('the mark of a changed file', () => {
  let world: ScanWorld;
  beforeAll(async () => {
    world = await openScanWorld('fsm');
  });
  afterAll(async () => {
    await world?.close();
  });

  const mark = async (id: string, value: string | null): Promise<unknown> =>
    await world.db.app.withBusiness(world.alpha.business, (tx) =>
      tx.query('update public.file_scans set found_changed_at = $2 where reference_id = $1', [
        id,
        value,
      ]),
    );
  const marked = async (id: string): Promise<Date | null> =>
    ((await stored(world, id)).scans[0]?.['found_changed_at'] ?? null) as Date | null;
  const now = async (): Promise<number> => {
    const [row] = await world.db.admin.execute<{ at: Date }>('select clock_timestamp() as at');
    return Number(row?.at);
  };

  it.each([
    ['a time long gone', LONG_AGO],
    ['a time to come', '2099-01-01T00:00:00Z'],
  ])(
    'is made from empty at the database’s own time, though the application sends %s',
    async (_, sent) => {
      const id = await referenceIn(world, 'ready');
      const before = await now();
      await mark(id, sent);
      const at = Number(await marked(id));
      expect(at).toBeGreaterThanOrEqual(before);
      expect(at).toBeLessThanOrEqual(await now());
    },
  );

  it('is neither moved nor emptied by the application', async () => {
    const id = await referenceIn(world, 'ready');
    await mark(id, LONG_AGO);
    const at = await marked(id);
    await expect(mark(id, null)).rejects.toMatchObject(held);
    await expect(mark(id, LONG_AGO)).rejects.toMatchObject(held);
    await expect(mark(id, '2099-01-01T00:00:00Z')).rejects.toMatchObject(held);
    expect(await marked(id)).toEqual(at);
    // The two other stamps stay the application's to make beside it.
    await world.db.app.withBusiness(world.alpha.business, (tx) =>
      tx.query(
        `update public.file_scans set audited_at = now(), object_removed_at = now()
          where reference_id = $1`,
        [id],
      ),
    );
    expect(await marked(id)).toEqual(at);
  });

  it('is not emptied by the owner either, whose way is the reopening', async () => {
    const id = await referenceIn(world, 'ready');
    await mark(id, LONG_AGO);
    await expect(
      world.db.admin.execute(
        'update public.file_scans set found_changed_at = null where reference_id = $1',
        [id],
      ),
    ).rejects.toMatchObject(held);
    expect(await marked(id)).not.toBeNull();
  });

  it('is emptied by a reopening, and can be made again after it', async () => {
    const id = await referenceIn(world, 'ready');
    await mark(id, LONG_AGO);
    const first = Number(await marked(id));
    await world.db.admin.execute(`select ops.reopen_file_scan($1, $2, 'put back')`, [
      world.alpha.business,
      id,
    ]);
    expect(await marked(id)).toBeNull();
    await mark(id, LONG_AGO);
    expect(Number(await marked(id))).toBeGreaterThan(first);
  });
});
