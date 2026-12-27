// SPDX-License-Identifier: AGPL-3.0-only
//
// `time.team`'s answer (#3660, owner decision Q77): who is timing what now in
// the business, for an owner or admin alone, over the tasks they may read.
// Each row is the person, the task and the start; nothing of anyone's other
// time, and no totals.

export interface TimeTeamRow {
  readonly person: { readonly personId: string; readonly name: string };
  readonly task: {
    readonly id: string;
    readonly key: string | null;
    readonly title: string | null;
  };
  readonly startedAt: string;
}

export interface TimeTeamResult {
  readonly ok: true;
  readonly running: readonly TimeTeamRow[];
}
