// SPDX-License-Identifier: AGPL-3.0-only
//
// The privacy runbook's one statement on the owner's connection (Erasure step 2): it removes a
// client's questionnaire submissions where no client-record delete takes them, a client record
// kept for its Xero contact or a submission an earlier erasure left behind. The application
// holds select and insert only on submissions, so it can never run this itself.

/** The runbook's statement, with the business and the client as `$1` and `$2`. */
export const OWNER_REMOVES_SUBMISSIONS: string =
  'delete from public.questionnaire_submissions where business_id = $1 and client_id = $2';

/** The statement as the runbook prints it, with its placeholders. */
export const OWNER_REMOVES_SUBMISSIONS_IN_RUNBOOK: string =
  'delete from questionnaire_submissions where business_id = <business> and client_id = <client>';
