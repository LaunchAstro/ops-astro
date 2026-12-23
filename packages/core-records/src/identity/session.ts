// SPDX-License-Identifier: AGPL-3.0-only
//
// What a resolved login runs as, apart from the resolver (`login-resolution.ts`), so the refusals
// it answers with (`access-ended.ts`) can name a session without importing the resolver back.

import type { Assurance, VerifiedSubject } from './verified-subject.ts';

/** What a resolved call runs as. The business is the server's value, not the caller's. */
export interface Session {
  readonly businessId: string;
  readonly loginId: string;
  readonly personId: string;
  readonly actorId: string;
  /**
   * The membership's role key, or null for an external party: a mapped person with no membership
   * whose whole standing is the record- or party-scoped grants they hold (minimum contract 8.1,
   * R4). Null rather than a word, so no role a preset names can be mistaken for one.
   */
  readonly roleKey: string | null;
  /**
   * How strongly the provider says this call signed in (C59): the level, and
   * the times of the first sign-in and of the second factor. The money
   * step-up reads it (`authority/step-up.ts`); nothing else grants on it.
   */
  readonly assurance: Assurance;
  /** Agent credential calls only (API-2): its ticked `collection:action` keys, which every
   *  grant check also asks within (`subjectsOf`); `actorId` is the agent, `personId` its person. */
  readonly credentialScope?: readonly string[];
  /** The verified token a person's session was resolved from (C58), for `sessionEndedSince`. */
  readonly presented?: VerifiedSubject;
}
