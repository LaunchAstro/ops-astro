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
// Served from one snapshot (`SNAPSHOT_READS`, `reads/execute.ts`): standing
// and this answer see the database at one instant, so a revoke committed
// during the read leaves the answer that was true at that instant, and the
// next request is refused for the ended access. Being a client is also read
// from the person's accepted client invitation, which a revoke never undoes:
// a person once seated as a client is never answered a teammate's face.

import { EFFECTIVE_GRANTS as EFFECTIVE } from '../../../core-records/src/index.ts';
import type { Session, TenantQuery } from '../../../core-records/src/index.ts';
import type { SessionPortal } from '../../../core-wire/src/index.ts';
import type { ReadRow } from './read-row.ts';

interface PortalRow {
  readonly client: boolean;
  readonly business_wide: boolean;
  readonly client_id: string | null;
  readonly name: string | null;
}

/**
 * The caller's portal: null for a member, an agent credential or a person
 * whose standing is another share; otherwise the one client a client lands on,
 * or none.
 */
export async function portalOf(tx: TenantQuery, session: Session): Promise<SessionPortal | null> {
  if (session.roleKey !== null || session.credentialScope !== undefined) return null;
  const rows = await tx.query<PortalRow>(
    `${EFFECTIVE},
     mine as (
       select e.scope_kind, e.scope_id from effective e
        where e.business_id = $1
          and e.collection = 'questionnaire' and e.action = 'read'
          and ((e.subject_kind = 'person' and e.subject_id = $2)
            or (e.subject_kind = 'actor' and e.subject_id = $3))
     )
     select exists (select 1 from mine)
              or exists (select 1 from public.invitations i
                          where i.business_id = $1 and i.person_id = $2
                            and i.client_id is not null and i.state = 'accepted') as client,
            exists (select 1 from mine where scope_kind = 'business') as business_wide,
            c.id as client_id, c.name
       from (select 1) as one
       left join public.clients c
         on c.business_id = $1
        and exists (select 1 from mine m where m.scope_kind = 'party' and m.scope_id = c.id)
      order by c.id`,
    [tx.businessId, session.personId, session.actorId],
  );
  if (rows[0]?.client !== true) return null;
  const [only, ...more] = rows;
  if (only?.business_wide !== false || more.length > 0 || only.client_id === null) {
    return { client: null };
  }
  return { client: { id: only.client_id, name: String(only.name) } };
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
