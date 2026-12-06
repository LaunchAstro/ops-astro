// SPDX-License-Identifier: AGPL-3.0-only
//
// `time.running`'s answer (#636): the caller's own running timer, on whatever
// task, by its entry's fields alone. It never carries the task's title, key or
// anything else of the task, so it is safe to answer after `task:read` is lost.

export interface TimeRunningResult {
  readonly ok: true;
  readonly running: {
    readonly taskId: string;
    readonly entryId: string;
    readonly startedAt: string;
  } | null;
}
