// SPDX-License-Identifier: AGPL-3.0-only
//
// Beginning an authenticator set-up again (C59). GoTrue refuses a new
// enrolment while an unfinished one stands: its name is taken for about five
// minutes, and ten is its limit. So a set-up left half way could not be begun
// again. On that refusal the login's own unfinished factors are removed, never
// a verified one, and the enrolment is asked once more. With none to remove,
// or one that stays, the refusal stands.

import type { EnrolAnswer, ProviderAnswer } from '../../../packages/core-commands/src/index.ts';

/** The provider's calls it makes, each with the person's own token. */
export interface EnrolCalls {
  readonly enrol: (accessToken: string) => Promise<EnrolAnswer>;
  /** The ids of the login's unverified factors, and no verified one's. */
  readonly unfinished: (accessToken: string) => Promise<ProviderAnswer<readonly string[]>>;
  readonly remove: (accessToken: string, factorId: string) => Promise<ProviderAnswer<void>>;
}

export const enrolAgain =
  (calls: EnrolCalls) =>
  async (accessToken: string): Promise<EnrolAnswer> => {
    const first = await calls.enrol(accessToken);
    if (first.ok || first.fault !== 'refused') return first;
    const unfinished = await calls.unfinished(accessToken);
    if (!unfinished.ok || unfinished.value.length === 0) return first;
    for (const factorId of unfinished.value) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time; the first that stays ends it
      if (!(await calls.remove(accessToken, factorId)).ok) return first;
    }
    return await calls.enrol(accessToken);
  };
