// SPDX-License-Identifier: AGPL-3.0-only
import { toPlainText, type TaskDetail } from '../../../core-wire/src/index.ts';

import type { Paging } from './detail.ts';

export type TaskReadOperands = {
  readonly recordId: string;
  readonly historyEventId?: string;
  readonly plain?: boolean;
} & Paging;

/** Format only the already-authorised projection; never fetch withheld fields. */
export function plainTask<T extends TaskDetail>(task: T): T {
  return {
    ...task,
    description: task.description === null ? null : toPlainText(task.description),
    agentBrief: task.agentBrief === null ? null : toPlainText(task.agentBrief),
  };
}
