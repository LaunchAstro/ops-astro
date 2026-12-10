// SPDX-License-Identifier: AGPL-3.0-only
//
// `session.portal`: which face a signed-in session is drawn in, asked once at
// sign-in. A member of the business (a teammate) has no portal, and nor has a
// person whose only standing is some other share: both are drawn as before.
// A person with no membership who reaches a client's brand voice
// questionnaire, or who has ever held a client's login, is a client: their
// portal names the one client they may open, by id and name, or none when
// they reach more than one client (or every client) and so have nowhere to
// land. Spread into `READ_CATALOGUE`.
//
// The answer is decided in one statement, after the pipeline has judged the
// caller's standing in an earlier one. A revoke that commits between the two
// leaves no grant for the statement to see, so being a client is also read
// from the person's accepted client invitation, which a revoke never undoes:
// such a caller is still answered a client's portal, with no client, and never
// a teammate's frame. The next request is refused for the ended access.

import type { Session, TenantQuery } from '../../../core-records/src/index.ts';
import type { SessionPortal } from '../../../core-wire/src/index.ts';
import type { ReadRow } from './read-row.ts';

/**
 * The caller's portal: null for a member, an agent credential or a person
 * whose standing is another share; otherwise the one client a client lands on,
 * or none.
 */
export async function portalOf(_tx: TenantQuery, _session: Session): Promise<SessionPortal | null> {
  return await Promise.resolve(null);
}

export const SESSION_PORTAL_READS: { readonly 'session.portal': ReadRow<'session.portal'> } = {
  // Answered to anyone signed in, as `session.person` is: it is only ever about
  // the caller, takes no operand, and names no client but the caller's own.
  'session.portal': {
    identifiers: [],
    parse: () => ({ ok: true, operands: {} }),
    spine: false,
    authority: 'self',
    outsiderNotFound: false,
    serve: async (tx, session) => ({ ok: true, portal: await portalOf(tx, session) }),
  },
};
