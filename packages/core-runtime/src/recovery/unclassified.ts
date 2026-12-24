// SPDX-License-Identifier: AGPL-3.0-only
//
// The wait between an unknown stop and its classification (#1936). A stop at
// an unknown settlement ends the attempt (`stopAtSettlement`), but its hold is
// classified `liability_unknown` only by the next recovery pass, which the
// server runs on its own sweep or as requests come in. In that window a
// person's `budget.record_outcome` or `budget.write_off` is still refused
// `LIABILITY_NOT_UNKNOWN`, the money held whole; these words say why and what
// to do. Nothing here moves money or takes a lock: it reads the rows the
// caller has already locked.

import type { TenantQuery } from '../../../core-records/src/index.ts';

/** The locked step as the person's command found it. */
export interface StepSeen {
  readonly attempt_id: string;
  readonly attempt_state: string;
  readonly reservation_state: string;
}

/** Whether the attempt's stop recorded an unknown outcome whose hold the pass has not classified. */
export async function awaitingClassification(
  tx: TenantQuery,
  row: StepSeen | undefined,
): Promise<boolean> {
  if (row === undefined) return false;
  if (row.reservation_state !== 'held' || row.attempt_state === 'liability_unknown') return false;
  const [found] = await tx.query<{ unknown: boolean }>(
    `select exists (select 1 from public.run_outcomes
                     where business_id = $1 and attempt_id = $2
                       and outcome = 'unknown_provider_outcome') as unknown`,
    [tx.businessId, row.attempt_id],
  );
  return found?.unknown === true;
}

export const WAIT_REASON =
  'this attempt stopped with an unknown outcome, and its hold is not classified yet';

/** The fix: what was not done, what makes the pass run, and to read the task again after it. */
export const waitFix = (nothingDone: string): string =>
  `${nothingDone} The server's next recovery pass classifies the hold; it runs on the server's ` +
  'own sweep or as requests come in. Read the task again after it, then try again.';
