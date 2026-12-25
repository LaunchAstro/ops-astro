// SPDX-License-Identifier: AGPL-3.0-only
//
// The dock task panel's body (MP-4-8, DS-COMP-38): where a task is changed
// beside the page. Its head's New task opens the new-task draft
// (`DraftPanel.tsx`, MP-4-13); the task's client is not on the wire yet
// (`clientSet` only), so a draft filed from here starts with no client. Its own field edits (the name, the assignee and the due
// date) are `PanelFields.tsx`. It mounts the pieces built for it: the
// handling ticks (MP-4-10), the description and agent brief fields (MP-4-7),
// the subtasks and time (MP-4-4, MP-4-6), the conversation (MP-4-5,
// `PanelConversation.tsx`), the folded trail (MP-4-16) and the task page's
// Agent pane (`PanelAgent.tsx`, S3), under the same
// Team and Agent counts and the same facts as the task page (MP-4-3, MP-4-9,
// MP-4-2).
//
// **The frame is not this file's.** Seating, floating, the sheet, back and
// forward and the one close path are the dock's (MP-3-1), which draws this
// body as its `task` panel: there the dock's X is the close (`docked`), and
// it closes through `onClose` as the panel's own Close does elsewhere.
//
// **Its own read, the page's rule.** The panel reads the task through
// `task.read` as the page does, and a write here asks the host to count a
// change (`onChanged`); the host hands the count back to both, so each reads
// again. The panel keeps its last answer drawn meanwhile, so a re-read leaves
// what is typed, the perspective and the folds where they were; the comment
// draft and the timer's stop are held above the read, so a failed one does too.
//
// **Its ids are its own.** The page and the panel are in one document, so
// every id drawn here carries the `panel` scope.
//
// **Escape closes the panel, never a control's Escape.** A key that started in
// a field, a select or a text box is that control's (TR-A3-3).

import { TaskTimerBoundary, useTimerRead, useTimerState } from './task-timer-context.tsx';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import type { OperationsClient } from '../../operations/client.ts';
import type {
  InternalTaskDetail as Task,
  TaskReadResult,
  TaskStateView,
} from '../../../../../packages/core-wire/src/index.ts';
import { hubOf } from '../../data/live.ts';
import { taskDependencyAdmission, useTaskDependencies } from '../../data/board-live.ts';
import { useRead } from '../../data/use-read.ts';
import { RecordState } from '../../views/record-state.tsx';
import { TaskFactStrip } from './Facts.tsx';
import { ScoreFields } from './ScoreFields.tsx';
import { History, useShowTrail } from './History.tsx';
import {
  Perspectives,
  perspectiveCounts,
  stepMarks,
  type ConversationTab,
  type PanelDoor,
  type Perspective,
} from './Perspectives.tsx';
import { PanelAgent, useDecisionNote, type AgentSideProps } from './PanelAgent.tsx';
import { PanelConversation, useConversationHeld } from './PanelConversation.tsx';
import { type PageContext } from './task-prefill.ts';
import type { ClientSeams } from './client-seam.ts';
import { PanelFields } from './PanelFields.tsx';
import { statesOf, withPageDefaults } from './read-defaults.ts';
import { useAssignments } from './assignment-context.tsx';
import { useRereadOn } from './reread-on.ts';
import { useUnansweredReread } from './unanswered-reread.ts';
import { TeamSubtasks } from './Subtasks.tsx';
import { useSubtaskDoor } from './subtask-door.ts';
import { HandlingTicks } from './Ticks.tsx';
import { DescriptionField } from './Writing.tsx';
import { PanelHead } from './PanelHead.tsx';
import { PanelDeleteRequest } from './PanelDeleteRequest.tsx';
import { PageWrites } from '../../records/page-writes.ts';

/** What opened the panel: the task, the door pressed, and the conversation tab it was pressed on. */
export interface PanelOpening {
  readonly taskKey: string;
  readonly door: PanelDoor;
  readonly tab: ConversationTab | null;
}

/** The Client field's seams (`client-seam.ts`) come in beside the rest. */
export interface TaskPanelProps extends ClientSeams {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly opening: PanelOpening;
  /** The host's count of changes made to the task here or on the page: a new count rereads. */
  readonly changes?: number;
  readonly onChanged: () => void;
  readonly onClose: () => void;
  /** Drawn by the dock, whose X closes it: the head draws no Close of its own. */
  readonly docked?: boolean;
  /** The head's New task (MP-4-13): a draft filed from this task. Absent, the door is not drawn live. */
  readonly onNewTask?: (page: PageContext) => void;
  readonly onOpenTask?: ((key: string, origin?: HTMLElement) => void) | undefined;
  /** Hand the host this person's timer stop while it runs on the task, or null. */
  readonly onLeaving?: (stop: (() => void) | null) => void;
}

const CONTROLS = new Set(['INPUT', 'SELECT', 'TEXTAREA']);
type Body = TaskPanelProps & {
  readonly fold: ReturnType<typeof useShowTrail>;
  readonly conversation: ReturnType<typeof useConversationHeld>;
};

export function TaskPanel(props: TaskPanelProps): ReactElement {
  return (
    <TaskTimerBoundary client={props.client} grantKey={props.grantKey}>
      <PageWrites>
        <TimerPanel {...props} />
      </PageWrites>
    </TaskTimerBoundary>
  );
}

/** The panel's task read, on the task's topic of the tab's one live stream (C4), as the task page reads it. */
function TimerPanel(props: TaskPanelProps): ReactElement {
  const { client, opening } = props;
  const fold = useShowTrail(client);
  const timerRead = useTimerRead(client, opening.taskKey);
  const assignments = useAssignments(client, props.grantKey);
  const conversation = useConversationHeld(opening.tab);
  const { state, reload, refresh, own } = useRead<TaskReadResult>({
    grantKey: props.grantKey,
    run: timerRead.run,
    deps: [opening.taskKey],
    live: {
      hub: hubOf(client),
      topic: (read) => ('task' in read ? `task:${read.task.id}` : undefined),
    },
  });
  useTaskDependencies(client, props.grantKey, refresh, taskDependencyAdmission(state, own));
  useRereadOn(props.changes ?? 0, reload);
  useRereadOn(timerRead.changed, reload);
  useRereadOn(assignments.state.changed, refresh);
  useUnansweredReread(state, refresh);
  useTimerStop(props, state.outcome === 'ready' ? state.value : null);
  const body = { ...props, fold, conversation, ...useDecisionNote(props, state.outcome) };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    const target = event.target as HTMLElement;
    if (CONTROLS.has(target.tagName) || target.closest('[role="listbox"]') !== null) return;
    event.preventDefault();
    props.onClose();
  };
  return (
    <aside className="dtp" data-task-panel aria-label="Task panel" onKeyDown={onKeyDown}>
      <RecordState state={state} subject="task" onRetry={reload} keep>
        {(value) =>
          'sharedTask' in value ? (
            <p className="card__sub">
              This task is shared with you; it is changed by its business.
            </p>
          ) : (
            <PanelBody
              {...body}
              task={withPageDefaults(value.task)}
              taskRead={value.task}
              states={statesOf(value)}
            />
          )
        }
      </RecordState>
    </aside>
  );
}

type PanelBodyProps = Body & AgentSideProps & { readonly states: readonly TaskStateView[] };

function PanelBody(props: PanelBodyProps): ReactElement {
  const { task } = props;
  const [perspective, setPerspective] = usePanelPerspective(props.opening);
  const body = useSubtaskDoor(props.opening, task.id, perspective, setPerspective);
  const counts = perspectiveCounts({
    steps: stepMarks(task.steps),
    proposals: task.proposals ?? [],
    stagedOutput: false,
  });
  return (
    <div ref={body} className="stack" data-task={task.id} data-revision={task.revision}>
      <PanelHead {...props} />
      {(task.deleteRequest ?? null) === null ? null : <PanelDeleteRequest {...props} />}
      <Perspectives
        name="panel-perspective"
        before={
          <>
            <PanelFacts {...props} />
            <PanelFields {...props} />
          </>
        }
        counts={counts}
        selected={perspective}
        onSelect={setPerspective}
        team={<PanelTeam {...props} />}
        agent={<PanelAgent {...props} />}
      />
    </div>
  );
}

function PanelTeam(props: PanelBodyProps): ReactElement {
  const { client, task } = props;
  return (
    <>
      <DescriptionField
        client={client}
        recordId={task.id}
        revision={task.revision}
        value={task.description}
        onSaved={props.onChanged}
      />
      <PanelWork {...props} />
      <PanelConversation
        grantKey={props.grantKey}
        client={client}
        task={task}
        held={props.conversation}
        onChanged={props.onChanged}
      />
      <History history={task.history} fold={props.fold} />
    </>
  );
}

type SideProps = Body & { readonly task: Task };

/**
 * While this person's timer runs on the task, the host holds its stop: closing
 * the panel or opening another task logs the time through `time.stop`, never
 * discarding it (MP-4-13, DP-07, D-33). The timer is known from the last read
 * that arrived and from a start or stop once answered (the setter handed
 * back), so neither a reread still out nor one that failed drops the stop. A
 * Start still out is left too: its entry stops once it has answered (#3797).
 */
function useTimerStop(props: TaskPanelProps, read: TaskReadResult | null): void {
  const admitted = useRef({ key: props.opening.taskKey, id: null as string | null });
  if (admitted.current.key !== props.opening.taskKey)
    admitted.current = { key: props.opening.taskKey, id: null };
  if (read !== null && 'task' in read) admitted.current.id = read.task.id;
  const { timer, state } = useTimerState();
  const { attempt, binding } = state;
  const starting = attempt?.command === 'time.start' && attempt.status === 'pending';
  const timed = binding?.task ?? (starting ? attempt.task : undefined);
  const taskId =
    timed !== undefined &&
    (timed.id === admitted.current.id || [timed.id, timed.key].includes(props.opening.taskKey))
      ? timed.id
      : null;
  // The stop outlives the body: the dock hides a panel before closing it (a
  // narrow window, a phone's one drawn panel), and that close still stops the
  // timer. A stop from a past owner's timer sends nothing.
  useEffect(() => {
    props.onLeaving?.(taskId === null ? null : () => timer?.leave(taskId));
  }, [timer, taskId, props.onLeaving]);
}

/** The subtasks and time, without the doors: this is where their edits happen. */
function PanelWork(props: SideProps): ReactElement {
  const [showAllTime, setShowAllTime] = useState(false);
  return (
    <TeamSubtasks
      client={props.client}
      grantKey={props.grantKey}
      task={props.task}
      showAllTime={showAllTime}
      onShowAllTime={setShowAllTime}
      onChanged={props.onChanged}
      onOpenPanel={undefined}
      onOpenTask={props.onOpenTask}
      doors={false}
    />
  );
}

/** Derived ownership and priority marks above the task's editable fields. */
function PanelFacts(props: SideProps): ReactElement {
  const { client, task } = props;
  return (
    <div className="dtp__facts">
      <TaskFactStrip
        task={task}
        handling={<HandlingTicks client={client} task={task} onChanged={props.onChanged} />}
        priorityMarks={<ScoreFields scope="panel" task={task} onChanged={props.onChanged} />}
      />
    </div>
  );
}

/** The Agent and reply doors pick the perspective; a re-read of the same opening keeps the chosen one. */
function usePanelPerspective(opening: PanelOpening) {
  const { taskKey, door, tab } = opening;
  const [perspective, setPerspective] = useState<Perspective>(door === 'agent' ? 'agent' : 'team');
  useEffect(() => {
    if (door === 'agent') setPerspective('agent');
    if (door === 'reply') setPerspective('team');
  }, [taskKey, door, tab]);
  return [perspective, setPerspective] as const;
}
