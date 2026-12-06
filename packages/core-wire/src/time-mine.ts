// SPDX-License-Identifier: AGPL-3.0-only
//
// `time.mine`'s answer (#2535): the caller's own time entries in one window,
// across every task, flat and oldest first; the client groups them by its own
// local day. An entry carries its task only while the caller may still read
// that task: on one they can no longer read, or a purged task's detached
// entry (ORCH58), `task` is null and nothing of the task is sent, not even
// its id. Another person's entries are never in it (RS-VAULT-9).

/** The task an entry was timed against, as the caller may read it now. */
export interface MyTimeTask {
  readonly id: string;
  /** The task's key; null for a reader outside the business, who is not shown keys. */
  readonly key: string | null;
  readonly title: string;
}

/** One of the caller's own entries. A running timer has no end and no minutes yet. */
export interface MyTimeEntry {
  readonly id: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly minutes: number | null;
  /** The caller's own note on their own entry. */
  readonly note: string;
  readonly source: 'timer' | 'log';
  readonly running: boolean;
  readonly task: MyTimeTask | null;
}

export interface TimeMineResult {
  readonly ok: true;
  readonly entries: readonly MyTimeEntry[];
  /** More entries started in the window than one answer holds; the oldest are sent. */
  readonly more: boolean;
}
