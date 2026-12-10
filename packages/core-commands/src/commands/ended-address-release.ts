// SPDX-License-Identifier: AGPL-3.0-only
//
// Stub for the red run: nothing is let go yet.

import type { BusinessId, Database } from '../../../core-records/src/index.ts';
import type { LoginProvider, SettleReport } from './access-end.ts';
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

export async function releaseEndedAddresses(
  _database: Database,
  _businessId: BusinessId,
  _provider: LoginProvider,
): Promise<SettleReport> {
  return await Promise.resolve({ attempted: 0, settled: 0, owed: 0, faults: 0 });
}
