// SPDX-License-Identifier: AGPL-3.0-only
//
// The way back for the one named owner (#4075), first in each pass: a request
// lives ten minutes, and the pass's other jobs wait on the provider one after
// another. The administrator's connection reads the requests and nothing
// else; the act runs on the application's login inside the business. The
// provider's step it leaves owed is taken by the same pass, as any reset's.

import { carryOutOwnerRecovery } from '../../packages/core-commands/src/index.ts';
import {
  isBusinessId,
  type AdminConnection,
  type Database,
} from '../../packages/core-records/src/index.ts';

interface Row {
  readonly id: string;
  readonly business_id: string;
  readonly person_id: string;
  readonly login_id: string;
  readonly factor_id: string;
  readonly asked_at: string;
}

/**
 * Requests of the last ten minutes not carried out yet, of the owner named now and no other: one
 * asked for before another was named is left to lapse. Answers how many this pass did.
 */
export async function recoverNamedOwner(
  admin: AdminConnection,
  database: Database,
): Promise<number> {
  const rows = await admin.execute<Row>(
    `select r.id, r.business_id, r.person_id, r.login_id, r.factor_id, r.asked_at::text as asked_at
       from ops.owner_recovery_requests r
       join ops.owner_recovery n on n.business_id = r.business_id
        and n.person_id = r.person_id and n.login_id = r.login_id
      where r.asked_at > clock_timestamp() - interval '10 minutes'
        and not exists (select 1 from public.factor_resets f where f.recovery_request_id = r.id)
      order by r.asked_at, r.id`,
  );
  let done = 0;
  for (const row of rows) {
    if (!isBusinessId(row.business_id)) continue;
    // oxlint-disable-next-line no-await-in-loop -- one request at a time
    const carried = await carryOutOwnerRecovery(database, {
      id: row.id,
      businessId: row.business_id,
      personId: row.person_id,
      loginId: row.login_id,
      factorId: row.factor_id,
      askedAt: row.asked_at,
    });
    if (carried) done += 1;
  }
  return done;
}
