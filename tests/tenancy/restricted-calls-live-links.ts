// SPDX-License-Identifier: AGPL-3.0-only
//
// #2708's part of the restricted-calls contract (20261210013841): the
// application holds nothing on `record_links`, reads and writes links through
// the view `live_record_links`, sees an ended link through
// `contact_link_history` and deletes a record's links through
// `delete_record_links`. Gathered with the other parts in
// `restricted-calls-mandates.ts` and spread into the main lists. Apart from
// them to keep each under the line limit.

/**
 * Table grants: nothing on the table; read, insert and delete on the view, whose updates go through definers. The
 * view runs as `ops_astro_link_path` under the table's row security, so it is
 * walked in its own case (`restricted-calls.test.ts`), not with the tables.
 */
export const LIVE_LINK_GROUPS: readonly (readonly [string, string])[] = [
  ['', 'record_links'],
  ['sid', 'live_record_links'],
];

/** The one view in the schema, the table it reads and the rows of it the view holds. */
export const VIEW_OF: Readonly<Record<string, { readonly table: string; readonly holds: string }>> =
  { 'public.live_record_links': { table: 'public.record_links', holds: 'ended_at is null' } };

export const VIEWS: readonly string[] = Object.keys(VIEW_OF);

/** 20261210013841 takes back every grant the application held on the table. */
export const LIVE_LINK_REVOKED: Readonly<
  Record<string, { readonly from: string; readonly letters: string }>
> = { 'public.record_links': { from: '20261210013841', letters: 'siud' } };

/** Executed: the history read, the delete of a record's links and the end of a contact link, all definers. */
export const LIVE_LINK_EXECUTES: readonly string[] = [
  'public.contact_link_history',
  'public.delete_record_links',
  'public.end_contact_link',
  'public.contact_link_lock',
  'public.contact_link_set_main',
  'public.contact_link_set_role',
];

/** A function answering a set: called with nulls, it answers no row. */
export const SET_ANSWERS: readonly string[] = [
  'public.contact_link_history',
  'public.contact_link_lock',
  // #4004: the scanner's own; the owner's call finds nothing due in no business.
  'ops.claim_file_scan',
];
