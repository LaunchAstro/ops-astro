// SPDX-License-Identifier: AGPL-3.0-only
//
// How long a reference upload waits for a database lock (#3187). An upload command holds its
// client's lock and the business's chain lock while it asks the store, so one queued behind
// another, or behind any slow write, must not hold its connection and its own locks for as long as
// that takes. Both of those locks are taken before the store is asked anything, so a wait for
// either that lapses has changed nothing there.

import type { TenantQuery } from '../../../core-records/src/index.ts';

/**
 * The longest each lock wait of a reference upload command lasts, as `lock_timeout`. It does not
 * cover the sign-in part: the caller's login is resolved (`withSession`) before the command and
 * its bound are reached, and a wait there is as long as any other command's.
 */
export const REFERENCE_LOCK_WAIT_MS = 5000;

const BOUNDED: ReadonlySet<string> = new Set([
  'reference.upload_start',
  'reference.upload_parts',
  'reference.upload_complete',
  'reference.import',
]);

/**
 * Bounds every later lock wait of this transaction, for a reference upload command alone. A lapsed
 * wait raises 55P03: the attempt rolls back whole, its locks go, the reference stays as it was and
 * the operation identity stays free, so the same request sent again is judged afresh.
 */
export async function boundReferenceLockWaits(tx: TenantQuery, command: string): Promise<void> {
  if (!BOUNDED.has(command)) return;
  await tx.query(`select set_config('lock_timeout', $1, true)`, [
    `${String(REFERENCE_LOCK_WAIT_MS)}ms`,
  ]);
}
