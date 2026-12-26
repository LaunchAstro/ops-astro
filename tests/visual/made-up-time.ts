// SPDX-License-Identifier: AGPL-3.0-only
//
// The made-up time reads for the width-and-theme harness: the person's own
// running timer (#636), and for the My time tab the person's time entries
// (#2535) and who is timing what now (#3660). Typed against the wire contract,
// like made-up-api.ts, and test side only.

import type {
  TimeMineResult,
  TimeRunningResult,
  TimeTeamResult,
} from '../../packages/core-wire/src/index.ts';

export const TIME_READS: {
  readonly 'time.mine': TimeMineResult;
  readonly 'time.running': TimeRunningResult;
  readonly 'time.team': TimeTeamResult;
} = {
  // None this week, so My time draws its empty week.
  'time.mine': { ok: true, entries: [], more: false },
  // None, so the timer bar draws idle.
  'time.running': { ok: true, running: null },
  // No one, so My time draws the empty list and no clock counts up in a capture.
  'time.team': { ok: true, running: [] },
};
