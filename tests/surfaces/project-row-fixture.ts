// SPDX-License-Identifier: AGPL-3.0-only

import type { ProjectRow } from '../../packages/ui/src/board/project-row.ts';

const defaults = (statusPosition: number) => ({
  assignee: null,
  due: null,
  completed: false,
  stage: null,
  status: 'Active',
  statusPosition,
  waitReason: null,
  category: null,
  awaitingDecision: false,
  estimate: null,
  actual: null,
  comments: { client: 0, mentions: 0, latest: null },
});

export const row = (id: string, over: Partial<ProjectRow> = {}): ProjectRow => ({
  id,
  key: `TSK-${id}`,
  name: `Task ${id}`,
  rank: { number: null, calc: 'not ranked: missing ease' },
  starred: false,
  client: null,
  ...defaults(2000),
  ...over,
});

export const plainRow = (id: string, over: Partial<ProjectRow> = {}): ProjectRow => ({
  id,
  key: id,
  name: id,
  client: null,
  rank: { number: null, calc: '' },
  starred: false,
  ...defaults(1),
  ...over,
});
