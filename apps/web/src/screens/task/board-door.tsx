// SPDX-License-Identifier: AGPL-3.0-only
import { Icon } from '@launchastro/ui';
import type { ReactElement } from 'react';
import type { InternalTaskDetail } from '../../../../../packages/core-wire/src/index.ts';
import { encodeBoardAddress } from '../projects/scoped-board.ts';

type BoardTask = Pick<InternalTaskDetail, 'board' | 'key'>;

export function owningBoardAddress(task: BoardTask): string | null {
  if (task.board !== null && !task.board.readable) return null;
  return encodeBoardAddress({
    ...(task.board === null ? { kind: 'unboarded' } : { kind: 'selected', boardId: task.board.id }),
    filters: [],
    focus: null,
    target: task.key,
  });
}

export function PanelBoardDoor(props: {
  readonly task: BoardTask;
  readonly compact?: boolean;
}): ReactElement | null {
  const href = owningBoardAddress(props.task);
  // A board the reader may not open is not named at all (#2585: no board words on staff screens).
  return href === null ? null : (
    <a
      className={props.compact ? 'dpanel__btn' : 'btn'}
      data-panel-head="board"
      aria-label="Open its board"
      title="Open its board"
      href={href}
    >
      {props.compact ? <Icon name="briefcase" /> : 'Open its board'}
    </a>
  );
}
