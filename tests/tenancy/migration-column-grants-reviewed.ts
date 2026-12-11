// SPDX-License-Identifier: AGPL-3.0-only

/** What a migration read by hand may hold: format() with any placeholder, a literal backslash. */
export interface ByHand {
  readonly anyFormat?: boolean;
  readonly literalBackslash?: boolean;
}

/** Exact migration versions reviewed for SQL the column-grant reader cannot infer. */
export const READ_BY_HAND: ReadonlyMap<string, ByHand> = new Map([
  // format() with %s: revokes each identity role membership read from pg_auth_members.
  ['20261004102910_identity_roles_hold_no_membership', { anyFormat: true }],
  // format() with %s: revokes function grants using pg_proc's regprocedure signatures.
  ['20261210013841_live_record_links', { anyFormat: true }],
  // E'\\': a check constraint refuses a backslash in a page address.
  ['0094_conversation_page_scope', { literalBackslash: true }],
]);
