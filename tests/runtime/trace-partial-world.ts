// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach } from 'vitest';
import { asTraceRole } from '../../apps/trace-export/main.ts';
import { connect, type Database } from '../../packages/core-records/src/tenancy/database.ts';
import {
  exportOnce,
  type Deliver,
  type Delivered,
  type ExportOutcome,
  type TraceDatabase,
} from '../../packages/core-runtime/src/index.ts';
import { liveWork, rows, openSchedules, seedSchedules } from './schedules-harness.ts';
import { age, append } from './aw-13-retention-world.ts';

import { awaitDue, drain, t, TRACE_KEY, noDatabase, openTraceTarget } from './aw-13-world.ts';

export const accepted: Delivered = { ok: true, status: 200, body: '{}' } as const;
export const partial: Delivered = {
  ok: true,
  status: 200,
  body: JSON.stringify({ partialSuccess: { rejectedSpans: '1', errorMessage: 'private-marker' } }),
} as const;

export async function traceConnection(): Promise<{ connection: Database; trace: TraceDatabase }> {
  const s = t.alpha;
  await s.db.admin.execute(`grant ops_astro_trace to "${s.db.loginRole}"`);
  const connection = connect(s.db.appUrl, { max: 1, source: 'partial-trace' });
  return { connection, trace: asTraceRole(connection) };
}

export async function freshRun(count = 2): Promise<string> {
  await drain(t.alpha);
  const work = await liveWork(t.alpha, 'partial response trace', 1_000);
  const run = String(work.picked['runId']);
  await drain(t.alpha);
  await append(run, count);
  await awaitDue(t.alpha);
  return run;
}

export async function splitRun(): Promise<string> {
  const run = await freshRun(1);
  await drain(t.alpha);
  await age(run, 31);
  await t.alpha.db.app.withBusiness(t.alpha.business, async (tx) => {
    await tx.query(
      `insert into public.trace_expiry_asks (business_id, id, run_id, after_tx, after_id)
      select $1, gen_random_uuid(), $2, after_tx, after_id from public.trace_export_cursors
      where business_id = $1`,
      [tx.businessId, run],
    );
  });
  await append(run, 50);
  await drain(t.alpha);
  await append(run, 100);
  await awaitDue(t.alpha);
  return run;
}

export async function exportTrace(trace: TraceDatabase, deliver: Deliver): Promise<ExportOutcome> {
  return await exportOnce(trace, t.alpha.business, TRACE_KEY, deliver);
}

export async function receipts(): Promise<
  readonly { code: string; id: string; tx: string; events: number }[]
> {
  return await rows<{ code: string; id: string; tx: string; events: number }>(
    t.alpha,
    `select code, from_id as id, from_tx::text as tx, events from public.trace_export_gaps
      where business_id = $1 and code in ('target_partial_rejection', 'target_partial_warning')
      order by from_tx, from_id`,
    [t.alpha.business],
  );
}

export async function cursorVersion(): Promise<string> {
  return JSON.stringify(
    await rows(
      t.alpha,
      `select after_tx::text, after_id, xmin::text from public.trace_export_cursors
      where business_id = $1`,
      [t.alpha.business],
    ),
  );
}

/** Each case owns its database, so a deliberately interrupted export cannot change another case. */
export function usePartialWorld(part: string): void {
  beforeEach(async () => {
    if (noDatabase) return;
    t.alpha = await openSchedules(part, 1_000_000);
    t.bravo = await seedSchedules(t.alpha.db, `${part}_bravo`, 1_000_000);
    t.target = await openTraceTarget();
  }, 180_000);
  afterEach(async () => {
    if (noDatabase) return;
    await t.target.close();
    await t.alpha.db.drop();
  });
}
