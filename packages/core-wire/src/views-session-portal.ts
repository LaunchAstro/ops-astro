// SPDX-License-Identifier: AGPL-3.0-only
//
// `session.portal`'s answer (moved out of `views.ts` for its line cap): which
// face a signed-in session is drawn in.

/** A client's portal: the one client it opens, or none when it reaches more than one. */
export interface SessionPortal {
  readonly client: { readonly id: string; readonly name: string } | null;
}

/** Null for a teammate, and for a person whose standing is some other share. */
export interface SessionPortalResult {
  readonly ok: true;
  readonly portal: SessionPortal | null;
}
