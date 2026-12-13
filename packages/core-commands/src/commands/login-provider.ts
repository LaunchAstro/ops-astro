// SPDX-License-Identifier: AGPL-3.0-only

import type { ProviderAnswer } from './account-factor-provider.ts';

/** The provider's call a release makes; `LoginProvider` carries it beside the others. */
export interface AddressReleaser {
  /**
   * Give an ended login's address up: the provider's user under `subject` is kept, banned, at an
   * address of its own that no one can hold. Absent where no admin key is held: then nothing is
   * sent and the address stays held.
   */
  releaseAddress?(subject: string): Promise<ProviderAnswer<void>>;
}

/** The provider's one call a settle makes; `LoginProvider` carries it beside C58's and C59's. */
export interface LoginMaker {
  /**
   * Make an accepted invitation's login under `subject`, our own id, with `email` confirmed.
   * `made` when the provider holds that user with that address (asked twice, still made); `taken`
   * when the address is another user's. Absent where no admin key is held: the row stays owed.
   */
  createUser?(subject: string, email: string): Promise<ProviderAnswer<'made' | 'taken'>>;
}

/**
 * The sign-in provider's two calls for a login whose access has ended: end every session it has
 * (which revokes their refresh tokens), and deactivate the login so it cannot sign in again.
 * Each is keyed by the provider's own subject and is safe to ask twice.
 */
export interface LoginProvider extends LoginMaker, AddressReleaser {
  endSessions(subject: string): Promise<ProviderAnswer<void>>;
  deactivate(subject: string): Promise<ProviderAnswer<void>>;
  /**
   * C59 (ORCH65-Q3): remove one factor of the login, an owner's reset of a
   * lost authenticator (`factor-reset.ts`). Absent where no admin key is
   * held: then nothing is sent and the step stays owed.
   */
  deleteFactor?(subject: string, factorId: string): Promise<ProviderAnswer<void>>;
}

/**
 * What one pass over a business's owed endings (or C59's resets) did, by
 * count only: `owed` is every one still owing a step after it, one another
 * retry holds included, and `faults` the ones this pass left owed on a fault
 * (for an ending, its login's lock not taken in time included).
 */
export interface SettleReport {
  readonly attempted: number;
  readonly settled: number;
  readonly owed: number;
  readonly faults: number;
}
