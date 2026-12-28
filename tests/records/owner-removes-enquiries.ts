// SPDX-License-Identifier: AGPL-3.0-only
//
// The privacy runbook's removal of a person's enquiries (#3342, Erasure step 2), and of their
// name from a client named after them, on the owner's connection: the application adds and reads
// enquiries and can never remove one, nor rename a client. The first names each
// row by its id, never a client, since a client's card can hold other people's enquiries beside
// this person's. The runbook prints the same statement, so page and proof cannot drift apart.

/** The enquiries `$2` of business `$1`, each id answered as it goes. */
export const OWNER_REMOVES_ENQUIRIES: string =
  'delete from public.enquiries where business_id = $1 and id = any($2::uuid[]) returning id';

/**
 * The name of client `$2` of business `$1`, where it is the person's own: the row stays, as audit
 * evidence points at it, and only its id is left in it.
 */
export const OWNER_UNNAMES_CLIENT: string =
  "update public.clients set name = 'Erased client ' || id where business_id = $1 and id = $2 returning id";

/** Both as the runbook prints them: no schema, their placeholders named. */
export const IN_RUNBOOK: readonly string[] = [
  OWNER_REMOVES_ENQUIRIES.replace('$2::uuid[]', '<enquiry ids>'),
  OWNER_UNNAMES_CLIENT.replace('$2', '<client>'),
].map((statement) => statement.replace('public.', '').replace('$1', '<business>'));
