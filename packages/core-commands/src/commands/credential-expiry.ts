// SPDX-License-Identifier: AGPL-3.0-only

import { CREDENTIAL_MAX_DAYS, type TenantQuery } from '../../../core-records/src/index.ts';
import { isTimestamp } from './values.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u;

/**
 * The expiry, or undefined unless it is a real UTC instant after now and within
 * the limit: never a 30 February `Date.parse` would roll into March.
 */
export function expiryOf(expiresAt: unknown, now: number): Date | undefined {
  if (typeof expiresAt !== 'string' || !INSTANT.test(expiresAt) || !isTimestamp(expiresAt)) {
    return undefined;
  }
  const at = Date.parse(expiresAt);
  if (!Number.isFinite(at) || at <= now || at > now + CREDENTIAL_MAX_DAYS * DAY_MS) {
    return undefined;
  }
  return new Date(at);
}

/** The issue ceiling uses the row's stamp; liveness uses the clock after a wait. */
export async function databaseClock(
  tx: TenantQuery,
  clock: 'now()' | 'clock_timestamp()',
): Promise<number> {
  const [row] = await tx.query<{ readonly at: Date }>(`select ${clock} as at`);
  if (row === undefined) throw new Error('credential clock unavailable');
  return row.at.getTime();
}
