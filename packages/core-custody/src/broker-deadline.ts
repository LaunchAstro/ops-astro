// SPDX-License-Identifier: AGPL-3.0-only
import type { TenantQuery } from '../../core-records/src/index.ts';
import { endBy } from './custody-request.ts';

/** The locked lease's remaining life, sampled after this host so query waits err early. */
export async function leaseEnd(tx: TenantQuery, leaseId: string): Promise<number> {
  const at = Date.now();
  const [lease] = await tx.query<{ left_ms: number }>(
    `select (extract(epoch from expires_at - clock_timestamp()) * 1000)::float8 as left_ms
       from public.leases where business_id = $1 and id = $2`,
    [tx.businessId, leaseId],
  );
  return endBy(at, lease?.left_ms ?? 0);
}
