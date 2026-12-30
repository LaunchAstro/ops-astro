// SPDX-License-Identifier: AGPL-3.0-only
//
// A verdict that lands beside somebody else's work on the same file (#4004).
// An import holds a file's copy row while it asks for its reference; a removal
// holds the reference alone. The landing takes the copy row, the reference and
// then the scan, so whichever comes first the other waits and both end, and it
// never waits for the client's or the business's own lock. Ordered by what the
// database says is waiting, never by a sleep.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { deadlocksBroken, gate, hold, waitingOn } from '../support/lock-waits.ts';
import {
  BYTES,
  DIGEST,
  openScanWorld,
  removing,
  scannerCalls,
  stored,
  waitingReference,
  type ScanWorld,
} from './file-scan-world.ts';

const serverUrl = databaseUrlFromEnvironment();
const LAND = `select ops.land_file_scan($1, $2, $3, 'clean', null, $4, $5, 'seen', 'made-up engine',
  clock_timestamp()) as landed`;
const landed = (rows: readonly unknown[]): unknown => (rows[0] as { landed?: unknown })?.landed;

// eslint-disable-next-line max-lines-per-function -- the orders of one race, on one database
describe.skipIf(serverUrl === undefined)('a verdict beside other work on its file', () => {
  let world: ScanWorld;
  let business: string;

  beforeAll(async () => {
    world = await openScanWorld('fsr');
    business = world.alpha.business;
  });
  afterAll(async () => {
    await world?.close();
  });

  /** A claimed scan, and the copy row an import would hold for its file. */
  const imported = async (): Promise<{
    readonly id: string;
    readonly source: string;
    readonly parameters: readonly unknown[];
  }> => {
    const id = await waitingReference(world);
    const source = randomUUID();
    await world.db.app.withBusiness(business, (tx) =>
      tx.query(
        `insert into public.client_reference_copies
           (business_id, voice_source_id, client_id, reference_id, manifest_digest, source_uploaded_at)
         values ($1, $2, $3, $4, $5, now())`,
        [business, source, world.alpha.client, id, DIGEST],
      ),
    );
    const row = await scannerCalls(world).claim(business);
    return { id, source, parameters: [business, row?.['scan'], row?.['claim'], BYTES, DIGEST] };
  };
  const copiedAt = async (source: string): Promise<unknown> =>
    (
      await world.db.admin.execute<{ copied_at: Date | null }>(
        'select copied_at from public.client_reference_copies where voice_source_id = $1',
        [source],
      )
    )[0]?.copied_at;
  /** What an import's finish locks, in its own order: the client, the copy row, the reference. */
  const lockClientAndCopy = async (tx: TenantQuery, source: string): Promise<void> => {
    await tx.query('select 1 from public.clients where business_id = $1 and id = $2 for update', [
      business,
      world.alpha.client,
    ]);
    await tx.query(
      `select 1 from public.client_reference_copies
        where business_id = $1 and voice_source_id = $2 for update`,
      [business, source],
    );
  };
  const lockReference = async (tx: TenantQuery, id: string): Promise<unknown> =>
    (
      await tx.query<{ status: string }>(
        `select status from public.client_references where business_id = $1 and id = $2 for update`,
        [business, id],
      )
    )[0]?.status;

  it('lands an imported file clean and stamps its copy', async () => {
    const file = await imported();
    expect(await copiedAt(file.source)).toBeNull();
    expect(landed(await world.scanner.execute(LAND, file.parameters))).toBe(true);
    expect((await stored(world, file.id)).reference?.status).toBe('ready');
    expect(await copiedAt(file.source)).toBeInstanceOf(Date);
  });

  it("ends beside an import's finish that came first", async () => {
    const file = await imported();
    const broken = await deadlocksBroken(world.db.admin);
    const held = gate();
    const go = gate();
    const finish = world.db.app.withBusiness(business, async (tx) => {
      await lockClientAndCopy(tx, file.source);
      held.release();
      await go.promise;
      return await lockReference(tx, file.id);
    });
    await held.promise;
    const landing = world.scanner.execute(LAND, file.parameters);
    await waitingOn(world.db.admin, 'transactionid', 'ops.land_file_scan');
    go.release();
    // The finish saw the file still waiting, and the verdict landed once it was done.
    expect(await finish).toBe('waiting');
    expect(landed(await landing)).toBe(true);
    expect((await stored(world, file.id)).reference?.status).toBe('ready');
    expect(await deadlocksBroken(world.db.admin)).toBe(broken);
  });

  it("ends beside an import's finish that came second", async () => {
    const file = await imported();
    const held = gate();
    const go = gate();
    const landing = world.scanner.transaction(async (execute) => {
      const rows = await execute(LAND, file.parameters);
      held.release();
      await go.promise;
      return landed(rows);
    });
    await held.promise;
    const finish = world.db.app.withBusiness(business, async (tx) => {
      await lockClientAndCopy(tx, file.source);
      return await lockReference(tx, file.id);
    });
    await waitingOn(world.db.admin, 'transactionid', 'public.client_reference_copies');
    go.release();
    expect(await landing).toBe(true);
    expect(await finish).toBe('ready');
  });

  it('waits for neither the client nor the business while it lands', async () => {
    const file = await imported();
    const holder = await hold(world.db.appUrl, business, async (tx) => {
      await tx.query('select 1 from public.clients where business_id = $1 for update', [business]);
      await tx.query('select 1 from public.businesses where id = $1 for update', [business]);
      await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [business]);
    });
    try {
      const answered = await world.scanner.transaction(async (execute) => {
        await execute(`set local lock_timeout = '2s'`);
        return landed(await execute(LAND, file.parameters));
      });
      expect(answered).toBe(true);
    } finally {
      await holder.letGo();
    }
  });

  it('changes nothing after a removal that came first, and is itself taken away by one that came second', async () => {
    const first = await imported();
    const holder = await hold(world.db.appUrl, business, (tx) => removing(tx, first.id));
    const late = world.scanner.execute(LAND, first.parameters);
    await waitingOn(world.db.admin, 'transactionid', 'ops.land_file_scan');
    await holder.letGo();
    expect(landed(await late)).toBe(false);
    expect((await stored(world, first.id)).reference).toMatchObject({
      status: 'removing',
      scan_engine: null,
    });

    const second = await imported();
    const held = gate();
    const go = gate();
    const landing = world.scanner.transaction(async (execute) => {
      const rows = await execute(LAND, second.parameters);
      held.release();
      await go.promise;
      return landed(rows);
    });
    await held.promise;
    const removal = world.db.app.withBusiness(business, (tx) => removing(tx, second.id));
    await waitingOn(world.db.admin, 'transactionid', 'update public.client_references');
    go.release();
    expect(await landing).toBe(true);
    await removal;
    const { reference, scans } = await stored(world, second.id);
    expect(reference).toMatchObject({ status: 'removing', scan_engine: null });
    expect(scans[0]).toMatchObject({ state: 'clean', audited_at: null });
  });
});
