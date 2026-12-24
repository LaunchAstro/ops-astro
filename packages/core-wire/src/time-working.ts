// SPDX-License-Identifier: AGPL-3.0-only
import type { PersonView } from './views-task.ts';

/**
 * Someone else timing a task now (owner decisions Q76 and Q77), the reader
 * never among them. A staff reader is sent the person alone; an owner or admin
 * of the business is also sent `startedAt`.
 */
export interface OtherWorking {
  readonly person: PersonView;
  readonly startedAt?: string;
}
