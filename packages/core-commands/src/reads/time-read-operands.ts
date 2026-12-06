// SPDX-License-Identifier: AGPL-3.0-only
//
// My time's read operands and answer (#2535), on their own as `review-read-operands.ts` is, so the
// read requests take them without importing the read's module.

import type { TimeMineResult } from '../../../core-wire/src/index.ts';

/** The caller's own entries started in [since, until): two instants, at most eight days apart. */
export interface TimeReadOperands {
  readonly 'time.mine': { readonly since: string; readonly until: string };
}

export type TimeReadsResult = TimeMineResult;
