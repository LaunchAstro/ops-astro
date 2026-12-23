// SPDX-License-Identifier: AGPL-3.0-only
//
// The grants a new business starts with, written by the database's owner
// (#3698). The application gives a grant only through `public.issue_grant`,
// under a key the giver already holds, and in a new business nobody holds one.
// So production's bootstrap, the local and staging seed and the upgrade
// drill's seed write the first ones here, on the owner's connection.

import type { Action } from '../../packages/core-records/src/authority/grants.ts';
import type {
  AdminConnection,
  TenantQuery,
} from '../../packages/core-records/src/tenancy/database.ts';

export interface FirstGrant {
  readonly personId: string;
  /** The person's own acting identity, recorded as the giver. */
  readonly actorId: string;
  readonly collection: string;
  readonly action: Action;
}

/** One transaction of the owner's in `businessId`, set as `withBusiness` sets it. */
export async function asOwnerOf<T>(
  admin: AdminConnection,
  businessId: string,
  run: (tx: TenantQuery) => Promise<T>,
): Promise<T> {
  return await admin.transaction(async (execute) => {
    await execute(`select set_config('app.business_id', $1, true)`, [businessId]);
    return await run({
      businessId,
      query: <Row>(text: string, parameters?: readonly unknown[]) => execute<Row>(text, parameters),
    });
  });
}

/** A root grant over the whole business; `tx` is the owner's, never the application's. */
export async function insertFirstGrant(tx: TenantQuery, grant: FirstGrant): Promise<void> {
  await tx.query(
    `insert into public.grants
       (business_id, id, subject_kind, subject_id, scope_kind, collection, action,
        granted_by_actor_id)
     values ($1, gen_random_uuid(), 'person', $2, 'business', $3, $4, $5)`,
    [tx.businessId, grant.personId, grant.collection, grant.action, grant.actorId],
  );
}
