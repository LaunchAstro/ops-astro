// SPDX-License-Identifier: AGPL-3.0-only
import type { TenantQuery } from './database.ts';

/**
 * `advisoryLock`'s exclusive lock on `key`, asked for once: false, with nothing waited for, while
 * somebody holds it. For system work that leaves a piece to a later pass (#4004).
 */
export async function tryAdvisoryLock(
  tx: Pick<TenantQuery, 'query'>,
  key: string,
): Promise<boolean> {
  const [row] = await tx.query<{ readonly held: boolean }>(
    'select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as held',
    [key],
  );
  return row?.held === true;
}
