// SPDX-License-Identifier: AGPL-3.0-only
//
// The dock task panel (MP-4-8), drawn by the dock as its `task` panel
// (dock/task-dock.ts). A new door or task remounts it; a new-task draft
// (MP-4-13) takes the same panel. Signed out, there is nothing to draw.
// `useDockPanel` holds the panel's state for the application: the host a
// screen opens rows through, and what the dock draws.

import { useCallback, useState, type ReactElement } from 'react';
import { Empty } from '@launchastro/ui';
import { pathTo } from '../../routes.ts';
import type { OperationsClient } from '../../operations/client.ts';
import type { Session } from '../../session/token.ts';
import { DraftPanel } from './DraftPanel.tsx';
import { TaskPanel } from './Panel.tsx';
import { scopeOf, useTaskPanel, type TaskPanelState } from './panel-host.ts';
import type { PageContext } from './task-prefill.ts';
import { readLast } from './last-task.ts';

interface DockPanelProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly session: Session | null;
  readonly storage: Storage | null;
}

export function useDockPanel(props: DockPanelProps): {
  readonly host: TaskPanelState['host'];
  /** What the dock draws: open while a task or a draft is, its door, and its own close. */
  readonly panel: {
    readonly open: boolean;
    readonly body: ReactElement;
    readonly door: string;
    readonly beside: boolean;
    /** False, closing nothing, while the draft's Create is out. */
    readonly close: () => boolean;
    /** A draft filed from the page or a door (DN-02); null signed out. */
    readonly file: ((page: PageContext) => void) | null;
    /** The rail's Task tab: the last task opened, or the plain line (#2588). */
    readonly reopen: (beside: boolean) => void;
  };
} {
  const { grantKey, session, storage } = props;
  const person = session === null ? null : `${session.businessKey}:${session.email}`;
  const taskPanel = useTaskPanel({ key: grantKey, person, storage });
  const { opening, draft, openDraft } = taskPanel;
  const file = useCallback((page: PageContext) => openDraft(scopeOf(page)), [openDraft]);
  // The Task tab with no task ever opened shows one plain line, for this owner only.
  const [noneFor, setNoneFor] = useState<NoneFor | null>(null);
  const none = noneFor?.key === grantKey && opening === null && draft === null;
  // Shift keeps what is open, as on every other tab (CS-7.29).
  const reopen = (beside: boolean): void => {
    const last = readLast(storage, person);
    if (last === null) setNoneFor({ key: grantKey, beside });
    else taskPanel.host.open(last.taskKey, last.door, last.tab ?? undefined, beside);
  };
  const close = (): boolean => {
    setNoneFor(null);
    return taskPanel.close();
  };
  return {
    host: taskPanel.host,
    panel: {
      open: session !== null && (opening !== null || draft !== null || none),
      body: <DockPanel {...props} taskPanel={taskPanel} none={none} />,
      door:
        opening === null
          ? pathTo('agency:projects-board')
          : pathTo('agency:task-detail', { key: opening.taskKey }),
      beside: taskPanel.beside || (none && noneFor.beside),
      close,
      file: session === null ? null : file,
      reopen,
    },
  };
}

/** The owner the plain no-task line is shown for, and whether Shift asked for it. */
interface NoneFor {
  readonly key: string;
  readonly beside: boolean;
}

function DockPanel(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly session: Session | null;
  readonly storage: Storage | null;
  readonly taskPanel: TaskPanelState;
  readonly none: boolean;
}): ReactElement | null {
  const { client, grantKey, session, taskPanel } = props;
  if (session === null) return null;
  if (taskPanel.draft !== null) {
    return (
      <DraftPanel
        key={`${grantKey}\u0000${String(taskPanel.draftKey)}`}
        client={client}
        storage={props.storage}
        person={`${session.businessKey}:${session.email}`}
        scope={taskPanel.draft}
        onCreated={(key) => {
          taskPanel.host.open(key, 'open');
          taskPanel.changed();
        }}
        onClose={taskPanel.close}
        docked
        hold={taskPanel.hold}
      />
    );
  }
  if (taskPanel.opening === null) return props.none ? NO_TASK_YET : null;
  return (
    <TaskPanel
      key={`${grantKey}\u0000${taskPanel.opening.taskKey}\u0000${taskPanel.opening.door}\u0000${taskPanel.opening.tab ?? ''}`}
      client={client}
      grantKey={grantKey}
      opening={taskPanel.opening}
      changes={taskPanel.host.changes}
      onChanged={taskPanel.changed}
      onClose={taskPanel.close}
      docked
      onNewTask={(page) => taskPanel.openDraft(scopeOf(page))}
      onOpenTask={(key, origin) => taskPanel.host.open(key, 'open', undefined, false, origin)}
      onLeaving={taskPanel.leaving}
      onDuplicated={(key) => {
        taskPanel.host.open(key, 'open');
        taskPanel.changed();
      }}
    />
  );
}

/** The Task tab before any task was opened here (#2588). */
const NO_TASK_YET = (
  <div className="stack" data-task-none>
    <Empty
      title="You haven't opened a task yet."
      description="Open one from Tasks and it will be here."
    />
  </div>
);
