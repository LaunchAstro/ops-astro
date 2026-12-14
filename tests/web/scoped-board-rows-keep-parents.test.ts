// SPDX-License-Identifier: AGPL-3.0-only
//
// The Tasks page narrows the board's rows to the person or client in its
// address before the board draws them. A subtask that passes while its parent
// does not keeps the parent, as context, so it still has a row to sit under;
// the subtasks under a kept task stay for its arrow; and nothing else is kept.

import { describe, expect, it } from 'vitest';
import { scopedBoardRows } from '../../apps/web/src/screens/projects/scoped-board-rows.ts';
import type { BoardAddress } from '../../apps/web/src/screens/projects/scoped-board.ts';
import type { BoardTask } from '../../packages/core-wire/src/index.ts';

const task = (id: string, assignee: string | null, parent?: string): BoardTask =>
  ({
    id,
    assignee: assignee === null ? null : { personId: assignee, name: assignee },
    client: null,
    ...(parent === undefined ? {} : { parent }),
  }) as unknown as BoardTask;

const scope: BoardAddress = { kind: 'unboarded', person: 'helper', filters: [], focus: null };

describe('the Tasks page keeps a matched subtask’s parent', () => {
  it('keeps the parent as context, and drops what nothing kept', () => {
    const rows = scopedBoardRows(
      [task('7', 'owner'), task('8', 'helper', '7'), task('9', 'owner', '7'), task('20', 'owner')],
      scope,
      [],
      '2026-12-14',
    );
    expect(rows.map((row) => [row.id, row.context === true])).toStrictEqual([
      ['7', true],
      ['8', false],
    ]);
  });

  it('keeps the subtasks under a kept task', () => {
    const rows = scopedBoardRows(
      [task('7', 'helper'), task('8', 'owner', '7'), task('10', 'owner', '8'), task('20', 'owner')],
      scope,
      [],
      '2026-12-14',
    );
    expect(rows.map((row) => [row.id, row.context === true])).toStrictEqual([
      ['7', false],
      ['8', false],
      ['10', false],
    ]);
  });
});
