// SPDX-License-Identifier: AGPL-3.0-only
//
// An unpriced conversation send's standing, judged again at custody's handoff
// (#1509): the caller's session not ended and their conversation grant live,
// at one locked instant, the grants held for share until custody has started.
// A revocation or ending committed after the call's row and before the send
// is seen, and nothing is sent; one that commits later waits for the send.
// Only the standing: the conversation row and the page task are not locked,
// so an archive or a purge on its way meets the reply where it always did.
// A paid send takes the fuller judgement of `conversation-paid.ts`.

import type { PaidSeams } from '../../../core-custody/src/index.ts';
import { sessionEndedSince, subjectsOf, withSession } from '../../../core-records/src/index.ts';
import type {
  BusinessId,
  Database,
  Session,
  TenantQuery,
  VerifiedSubject,
} from '../../../core-records/src/index.ts';
import { holdCoveringGrants, lockedInstant } from '../../../core-runtime/src/index.ts';
import { heldElsewhere } from './conversation-pieces.ts';
import { holdsOwnConversations } from './conversations.ts';
import { isCommandRefusal } from './refusal.ts';

/** The session live and a conversation grant held at one locked instant; a grant being written refuses. */
async function stillStanding(tx: TenantQuery, session: Session): Promise<boolean> {
  if (await sessionEndedSince(tx, session)) return false;
  const held = new Set(await holdCoveringGrants(tx, subjectsOf(session), 'conversation', 'nowait'));
  const at = await lockedInstant(tx);
  return await holdsOwnConversations(tx, session, { at, held });
}

/** The seams the broker judges an unpriced send on at the handoff; it keeps nothing through them. */
export function standingSeams(
  database: Database,
  businessId: BusinessId,
  presented: VerifiedSubject,
): Pick<PaidSeams, 'asCaller'> {
  return {
    asCaller: async (work) => {
      // Boxed, so a refusal is told apart from whatever the work answers.
      const done = await withSession(database, businessId, presented, async (tx, session) => ({
        value: await work(tx, {
          stillAdmitted: async () => await stillStanding(tx, session),
          keep: async () => await Promise.resolve(false),
        }),
      })).catch(heldElsewhere);
      return done === undefined || isCommandRefusal(done) ? undefined : done.value;
    },
  };
}
