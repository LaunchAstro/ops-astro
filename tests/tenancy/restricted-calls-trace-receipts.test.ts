// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Real restricted trace-role calls prove receipt tenancy, constraints, append-only enforcement and business-scoped duplicate handling.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { asTraceRole } from '../../apps/trace-export/main.ts';
import { createFreshDatabase, type FreshDatabase } from '../support/fresh-database.ts';
import { insertBusiness } from '../identity/fixture.ts';
import type { TraceDatabase } from '../../packages/core-runtime/src/index.ts';

const noDatabase = process.env['DATABASE_URL'] === undefined;
let db: FreshDatabase;
let trace: TraceDatabase;
let alpha: string;
let bravo: string;
beforeAll(async () => {
  if (noDatabase) return;
  db = await createFreshDatabase({ part: 'trace_receipt_calls' });
  alpha = await insertBusiness(db.app, 'trace-receipt-alpha');
  bravo = await insertBusiness(db.app, 'trace-receipt-bravo');
  await db.admin.execute(`grant ops_astro_trace to "${db.loginRole}"`);
  trace = asTraceRole(db.app);
}, 180_000);
afterAll(async () => {
  await db?.drop();
});

const INSERT = `insert into public.trace_export_gaps (business_id, id, code, from_tx, from_id, events)
  values ($1, $2, $3, $4::xid8, $5::uuid, $6) on conflict do nothing returning id`;

it.skipIf(noDatabase).each(['target_partial_rejection', 'target_partial_warning'])(
  'Trace receipt restricted calls: %s is tenant-scoped, deduplicated and append only',
  async (code) => {
    const id = randomUUID();
    const event = randomUUID();
    await trace.withBusiness(alpha, async (tx) => {
      expect(await tx.query(INSERT, [alpha, id, code, '123', event, 1])).toHaveLength(1);
      expect(await tx.query(INSERT, [alpha, randomUUID(), code, '123', event, 1])).toEqual([]);
      const otherCode =
        code === 'target_partial_rejection' ? 'target_partial_warning' : 'target_partial_rejection';
      expect(await tx.query(INSERT, [alpha, randomUUID(), otherCode, '123', event, 1])).toEqual([]);
    });
    await trace.withBusiness(bravo, async (tx) => {
      expect(await tx.query('select * from public.trace_export_gaps where id = $1', [id])).toEqual(
        [],
      );
      expect(await tx.query(INSERT, [bravo, randomUUID(), code, '123', event, 1])).toHaveLength(1);
    });
    await expect(
      trace.withBusiness(
        bravo,
        async (tx) => await tx.query(INSERT, [alpha, randomUUID(), code, '124', randomUUID(), 1]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    for (const statement of [
      'update public.trace_export_gaps set events = events where id = $1',
      'delete from public.trace_export_gaps where id = $1',
    ]) {
      // eslint-disable-next-line no-await-in-loop -- each forbidden mutation commits or refuses independently
      await expect(
        trace.withBusiness(alpha, async (tx) => await tx.query(statement, [id])),
      ).rejects.toMatchObject({ code: '42501' });
      // eslint-disable-next-line no-await-in-loop -- the owner also cannot rewrite a receipt
      await expect(db.admin.execute(statement, [id])).rejects.toThrow('append only');
    }
  },
);

it.skipIf(noDatabase).each([
  [null, randomUUID(), 1],
  ['123', null, 1],
  ['123', randomUUID(), 2],
])(
  'Trace receipt restricted calls: malformed receipt place or count %j %j %j is refused',
  async (txid, event, count) => {
    await expect(
      trace.withBusiness(
        alpha,
        async (tx) =>
          await tx.query(INSERT, [
            alpha,
            randomUUID(),
            'target_partial_rejection',
            txid,
            event,
            count,
          ]),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint_name: 'trace_export_gaps_terminal_event' });
  },
);

it.skipIf(noDatabase)(
  'Trace receipt restricted calls: legacy gaps keep their cursor and multi-event meaning',
  async () => {
    expect(
      await trace.withBusiness(
        alpha,
        async (tx) =>
          await tx.query(INSERT, [alpha, randomUUID(), 'target_timeout', null, null, 25]),
      ),
    ).toHaveLength(1);
  },
);
