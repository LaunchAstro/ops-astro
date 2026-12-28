// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Real trace-role transactions prove partial receipts survive split delivery, rollback, takeover and restart.
/* eslint-disable require-await -- deterministic async transport and query ports */

import { expect, it } from 'vitest';
import type { TraceDatabase } from '../../packages/core-runtime/src/index.ts';
import { ageLease, noDatabase, spanIds, t } from './aw-13-world.ts';
import {
  accepted,
  exportTrace,
  freshRun,
  partial,
  receipts,
  splitRun,
  traceConnection,
  usePartialWorld,
} from './trace-partial-world.ts';

usePartialWorld('trace_partial_delivery');

function latch(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve: (() => void) | undefined;
  const promise = new Promise<void>((open) => {
    resolve = open;
  });
  return { promise, resolve: () => resolve?.() };
}

it.skipIf(noDatabase)(
  'Trace partial delivery: a rival refreshes receipts committed after its batch read',
  async () => {
    await freshRun(2);
    const first = await traceConnection();
    const rival = await traceConnection();
    const read = latch();
    const resume = latch();
    let initial = true;
    const paused: TraceDatabase = {
      withBusiness: async (business, run) => {
        const answer = await rival.trace.withBusiness(business, run);
        if (initial) {
          initial = false;
          read.resolve();
          await resume.promise;
        }
        return answer;
      },
    };
    const sent: string[] = [];
    let restarted: ReturnType<typeof exportTrace> | undefined;
    try {
      await exportTrace(first.trace, async () => {
        await ageLease(t.alpha);
        restarted = exportTrace(paused, async (body) => {
          sent.push(body);
          return accepted;
        });
        await read.promise;
        return partial;
      });
      expect(await receipts()).toHaveLength(2);
      resume.resolve();
      expect(await restarted).toEqual({ kind: 'delivered', spans: 0 });
      expect(sent).toEqual([]);
    } finally {
      resume.resolve();
      await restarted;
      await first.connection.close();
      await rival.connection.close();
    }
  },
);

it.skipIf(noDatabase)(
  'Trace partial delivery: the first split half is terminal and the second still sends with a renewed lease',
  async () => {
    await splitRun();
    const { connection, trace } = await traceConnection();
    const bodies: string[] = [];
    const versions: string[] = [];
    const before = (await receipts()).length;
    try {
      const result = await exportTrace(trace, async (body) => {
        bodies.push(body);
        const rows = await t.alpha.db.admin.execute<{ version: string }>(
          'select xmin::text as version from public.trace_export_cursors where business_id = $1',
          [t.alpha.business],
        );
        versions.push(rows[0]?.version ?? 'missing');
        if (bodies.length === 1) return { ok: true, status: 413, body: '{}' };
        return bodies.length === 2 ? partial : accepted;
      });
      expect(bodies.map((body) => spanIds([body]).length)).toEqual([150, 75, 75]);
      expect(new Set(versions).size).toBe(3);
      expect(result).toMatchObject({ kind: 'gap', code: 'target_partial_rejection' });
      expect((await receipts()).length - before).toBe(75);
    } finally {
      await connection.close();
    }
  },
);

it.skipIf(noDatabase)(
  'Trace partial delivery: a later failure and a rival restart never retry a receipted half',
  async () => {
    await splitRun();
    const { connection, trace } = await traceConnection();
    const rival = await traceConnection();
    const bodies: string[] = [];
    try {
      await exportTrace(trace, async (body) => {
        bodies.push(body);
        if (bodies.length === 1) return { ok: true, status: 413, body: '{}' };
        return bodies.length === 2 ? partial : { ok: true, status: 503, body: '{}' };
      });
      const terminal = spanIds(bodies.slice(1, 2));
      const retried: string[] = [];
      await exportTrace(rival.trace, async (body) => {
        retried.push(body);
        return accepted;
      });
      expect(spanIds(retried).filter((id) => terminal.includes(id))).toEqual([]);
      expect(spanIds(retried)).toHaveLength(75);
    } finally {
      await connection.close();
      await rival.connection.close();
    }
  },
);

it.skipIf(noDatabase)(
  'Trace partial delivery: losing the lease after the first half stops all later sends',
  async () => {
    await splitRun();
    const { connection, trace } = await traceConnection();
    const rival = await traceConnection();
    let sent = 0;
    try {
      const result = await exportTrace(trace, async () => {
        sent += 1;
        if (sent === 1) return { ok: true, status: 413, body: '{}' };
        await ageLease(t.alpha);
        await rival.trace.withBusiness(t.alpha.business, async (tx) => {
          await tx.query(
            `update public.trace_export_cursors set lease_holder = gen_random_uuid(),
          lease_until = clock_timestamp() + interval '60 seconds' where business_id = $1`,
            [tx.businessId],
          );
        });
        return partial;
      });
      expect(result).toEqual({ kind: 'held' });
      expect(sent).toBe(2);
    } finally {
      await ageLease(t.alpha);
      await connection.close();
      await rival.connection.close();
    }
  },
);

it.skipIf(noDatabase)(
  'Trace partial delivery: a receipt transaction failure rolls back its whole body',
  async () => {
    await freshRun();
    const { connection, trace } = await traceConnection();
    const before = await receipts();
    const failing: TraceDatabase = {
      withBusiness: async (business, run) =>
        await trace.withBusiness(business, async (tx) => {
          const result = await run({
            ...tx,
            query: async (sql, values) => {
              const answer = await tx.query(sql, values);
              if (/insert into public.trace_export_gaps/u.test(sql))
                throw new Error('receipt write interrupted');
              return answer as never;
            },
          });
          return result;
        }),
    };
    try {
      await expect(exportTrace(failing, async () => partial)).rejects.toThrow(
        'receipt write interrupted',
      );
      expect(await receipts()).toEqual(before);
    } finally {
      await ageLease(t.alpha);
      await connection.close();
    }
  },
);

it.skipIf(noDatabase)(
  'Trace partial delivery: another business receipt cannot suppress an own-business event',
  async () => {
    await freshRun(1);
    const { connection, trace } = await traceConnection();
    try {
      const [event] = await t.alpha.db.admin.execute<{ id: string; tx: string }>(
        `select ev.id, ev.tx::text from public.run_events ev join public.trace_export_cursors c on c.business_id = ev.business_id
        where ev.business_id = $1 and (ev.tx, ev.id) > (c.after_tx, c.after_id) order by ev.tx, ev.id limit 1`,
        [t.alpha.business],
      );
      if (event === undefined) throw new Error('pending event missing');
      await trace.withBusiness(t.bravo.business, async (tx) => {
        await tx.query(
          `insert into public.trace_export_gaps (business_id, id, code, from_tx, from_id, events)
        values ($1, gen_random_uuid(), 'target_partial_rejection', $2::xid8, $3::uuid, 1)`,
          [tx.businessId, event.tx, event.id],
        );
      });
      const sent: string[] = [];
      expect(
        await exportTrace(trace, async (body) => {
          sent.push(body);
          return accepted;
        }),
      ).toEqual({ kind: 'delivered', spans: 1 });
      expect(spanIds(sent)).toHaveLength(1);
    } finally {
      await connection.close();
    }
  },
);
