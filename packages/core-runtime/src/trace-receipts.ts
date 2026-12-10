// SPDX-License-Identifier: AGPL-3.0-only

import type { TenantQuery } from '../../core-records/src/index.ts';
import type { TerminalCode } from './trace-delivery.ts';

/** Correlated to event ev and the query's business $1, including under row security. */
export const TERMINAL_RECEIPT = `exists (
  select 1 from public.trace_export_gaps receipt
   where receipt.business_id = $1 and receipt.from_tx = ev.tx and receipt.from_id = ev.id
     and receipt.code in ('target_partial_rejection', 'target_partial_warning'))`;

/**
 * An acknowledged partial body is terminal in full: OTLP gives no rejected event ids.
 * These monotonic observations survive lease loss, but never authorise cursor advancement.
 * A remote acknowledgement before this transaction commits remains a crash gap.
 */
export async function recordTerminal(
  tx: TenantQuery,
  code: TerminalCode,
  events: readonly { readonly id: string }[],
): Promise<void> {
  await tx.query(
    `insert into public.trace_export_gaps (business_id, id, code, from_tx, from_id, events)
     select $1, gen_random_uuid(), $2, ev.tx, ev.id, 1 from public.run_events ev
      where ev.business_id = $1 and ev.id = any($3::uuid[])
     on conflict do nothing`,
    [tx.businessId, code, events.map((event) => event.id)],
  );
}
