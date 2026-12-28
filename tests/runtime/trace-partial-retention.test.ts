// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Committed terminal receipts survive exporter interruption and retention restores only nonterminal spans under the trace role.
/* eslint-disable require-await -- deterministic async transport and query ports */

import { expect, it } from 'vitest';
import { expireOnce, type TraceDatabase } from '../../packages/core-runtime/src/index.ts';
import { age, append, eventIds } from './aw-13-retention-world.ts';
import { ageLease, awaitDue, drain, noDatabase, spanIds, t, TRACE_KEY } from './aw-13-world.ts';
import {
  cursorVersion,
  exportTrace,
  freshRun,
  partial,
  receipts,
  traceConnection,
  usePartialWorld,
} from './trace-partial-world.ts';

usePartialWorld('trace_partial_retention');

it.skipIf(noDatabase).each(['rejection', 'warning'])(
  'Trace partial retention: a committed %s receipt survives no cursor advance and permits expiry without new events',
  // eslint-disable-next-line max-lines-per-function -- one interrupted transaction followed by restart and expiry
  async (kind) => {
    const runId = await freshRun();
    const { connection, trace } = await traceConnection();
    const rival = await traceConnection();
    const before = (await receipts()).length;
    const interrupted: TraceDatabase = {
      withBusiness: async (business, run) => {
        let receipt = false;
        const result = await trace.withBusiness(
          business,
          async (tx) =>
            await run({
              ...tx,
              query: async (sql, values) => {
                const answer = await tx.query(sql, values);
                if (/insert into public.trace_export_gaps/u.test(sql)) receipt = true;
                return answer as never;
              },
            }),
        );
        if (receipt) throw new Error('stopped after receipt commit');
        return result;
      },
    };
    try {
      await expect(
        exportTrace(interrupted, async (body) => {
          await t.target.deliver(body);
          return kind === 'rejection'
            ? partial
            : {
                ok: true,
                status: 200,
                body: '{"partialSuccess":{"rejectedSpans":"0","errorMessage":"warning"}}',
              };
        }),
      ).rejects.toThrow('stopped after receipt commit');
      expect((await receipts()).length - before).toBe(2);
      await ageLease(t.alpha);
      const sent: string[] = [];
      expect(
        await exportTrace(rival.trace, async (body) => {
          sent.push(body);
          return await t.target.deliver(body);
        }),
      ).toEqual({ kind: 'delivered', spans: 0 });
      expect(sent).toEqual([]);
      const ids = await eventIds(runId);
      const cursor = await t.alpha.db.admin.execute<{ id: string }>(
        'select after_id as id from public.trace_export_cursors where business_id = $1',
        [t.alpha.business],
      );
      expect(cursor[0]?.id).toBe(ids.at(-1));
      await age(runId, 31);
      expect(
        await expireOnce(rival.trace, t.alpha.business, TRACE_KEY, t.target.expiry),
      ).toContainEqual({ runs: 1, confirmed: 1, code: null });
    } finally {
      await ageLease(t.alpha);
      await connection.close();
      await rival.connection.close();
    }
  },
);

async function askAtCursor(runId: string): Promise<void> {
  await t.alpha.db.app.withBusiness(t.alpha.business, async (tx) => {
    await tx.query(
      `insert into public.trace_expiry_asks (business_id, id, run_id, after_tx, after_id)
      select $1, gen_random_uuid(), $2, after_tx, after_id from public.trace_export_cursors where business_id = $1`,
      [tx.businessId, runId],
    );
  });
}

it.skipIf(noDatabase)(
  'Trace partial retention: only terminal newer events confirm without cursor or version churn',
  async () => {
    const runId = await freshRun(1);
    await drain(t.alpha);
    await age(runId, 31);
    await askAtCursor(runId);
    await append(runId, 1);
    await awaitDue(t.alpha);
    const { connection, trace } = await traceConnection();
    try {
      await exportTrace(trace, async () => partial);
      t.target.stored.clear();
      t.target.spans.clear();
      const before = await cursorVersion();
      expect(await expireOnce(trace, t.alpha.business, TRACE_KEY, t.target.expiry)).toContainEqual({
        runs: 1,
        confirmed: 1,
        code: null,
      });
      expect(await cursorVersion()).toBe(before);
      expect(await expireOnce(trace, t.alpha.business, TRACE_KEY, t.target.expiry)).toEqual([]);
      expect(await cursorVersion()).toBe(before);
    } finally {
      await connection.close();
    }
  },
);

it.skipIf(noDatabase)(
  'Trace partial retention: another missing span of the same run still restores without retrying its terminal event',
  async () => {
    const runId = await freshRun(1);
    await drain(t.alpha);
    await age(runId, 31);
    const [place] = await t.alpha.db.admin.execute<{ tx: string; id: string }>(
      'select after_tx::text as tx, after_id as id from public.trace_export_cursors where business_id = $1',
      [t.alpha.business],
    );
    if (place === undefined) throw new Error('cursor missing');
    await append(runId, 1);
    await drain(t.alpha);
    await append(runId, 1);
    await awaitDue(t.alpha);
    const { connection, trace } = await traceConnection();
    const terminal: string[] = [];
    try {
      await exportTrace(trace, async (body) => {
        terminal.push(body);
        return partial;
      });
      expect(spanIds(terminal)).toHaveLength(1);
      t.target.stored.clear();
      t.target.spans.clear();
      await trace.withBusiness(t.alpha.business, async (tx) => {
        await tx.query(
          `insert into public.trace_expiry_asks (business_id, id, run_id, after_tx, after_id)
        values ($1, gen_random_uuid(), $2, $3::xid8, $4::uuid)`,
          [tx.businessId, runId, place.tx, place.id],
        );
      });
      await expireOnce(trace, t.alpha.business, TRACE_KEY, t.target.expiry);
      const restored: string[] = [];
      await exportTrace(trace, async (body) => {
        restored.push(body);
        return await t.target.deliver(body);
      });
      expect(spanIds(restored)).toHaveLength(1);
      expect(spanIds(restored).some((id) => spanIds(terminal).includes(id))).toBe(false);
    } finally {
      await connection.close();
    }
  },
);
