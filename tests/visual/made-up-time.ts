// SPDX-License-Identifier: AGPL-3.0-only
//
// The made-up time reads for the width-and-theme harness: the person's own
// running timer (#636) and time entries for the My time tab (#2535). Typed
// against the wire contract, like made-up-api.ts, and test side only.

import type { TimeMineResult, TimeRunningResult } from '../../packages/core-wire/src/index.ts';

export const TIME_READS: {
  readonly 'time.mine': TimeMineResult;
  readonly 'time.running': TimeRunningResult;
} = {
  // None this week, so My time draws its empty week.
  'time.mine': { ok: true, entries: [], more: false },
  // None, so the timer bar draws idle.
  'time.running': { ok: true, running: null },
};
