// SPDX-License-Identifier: AGPL-3.0-only
//
// The privacy runbook's two statements on the owner's connection (Erasure step 2): one finds a
// business's submissions whose client record is gone (left by an erasure under the earlier
// runbook), the other removes a client's submissions where no client-record delete takes them
// (a client record kept for its Xero contact, or a left-over one). The application holds
// select and insert only on submissions, so it can never run the removal itself. The runbook
// prints each with `<business>` and `<client>` for `$1` and `$2`; `inRunbook` gives that form
// from the statement the tests run, so the page and the proof cannot drift apart.

import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';

/** A business's left-over submissions, by client, with the business as `$1`. */
export const LEFT_OVER_SUBMISSIONS: string =
  'select distinct client_id from public.questionnaire_submissions s where s.business_id = $1 ' +
  'and not exists (select 1 from public.records r where r.business_id = s.business_id ' +
  'and r.id = s.client_id)';

/** The removal of a client's submissions, with the business and the client as `$1` and `$2`. */
export const OWNER_REMOVES_SUBMISSIONS: string =
  'delete from public.questionnaire_submissions where business_id = $1 and client_id = $2 ' +
  'returning client_id';

/** A statement as the runbook prints it: no schema, its placeholders named. */
export const inRunbook = (statement: string): string =>
  statement.replaceAll('public.', '').replaceAll('$1', '<business>').replaceAll('$2', '<client>');

/**
 * One transaction on the owner's connection as the runbook gives it: row security off, so a
 * login that cannot pass it errors rather than seeing no rows; `statement` with `parameters`.
 */
export async function asOwner<Row>(
  admin: AdminConnection,
  statement: string,
  parameters: readonly unknown[],
): Promise<readonly Row[]> {
  return await admin.transaction(async (execute) => {
    await execute('set local row_security = off');
    return await execute<Row>(statement, parameters);
  });
}
