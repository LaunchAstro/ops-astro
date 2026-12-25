// SPDX-License-Identifier: AGPL-3.0-only
import { NoTasks } from './NoTasks.tsx';
import { ReviewOverview } from './ReviewOverview.tsx';
import { BoardEditRecoveries, useBoardEditRead } from './board-edit-context.tsx';
import { useAssignments } from '../task/assignment-context.tsx';
import { AssignmentRecoveries } from '../task/AssignmentRecovery.tsx';
import { useMayStopTimer, useTimerState } from '../task/task-timer-context.tsx';
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { ProjectsBoard, withSubtaskTotals } from '@launchastro/ui';
import { rowOf, rowActions, STAGES, type BoardPanelHost, type RowOpened } from '../projects-row.ts';
import type { ClientView, TaskBoardResult } from '../../../../../packages/core-wire/src/index.ts';
import type { ReadState } from '../../data/authorised-read.ts';
import { useBoardProjectionRead } from '../../data/board-live.ts';
import { opensRead } from '../../data/use-read.ts';
import { RecordState } from '../../views/record-state.tsx';
import { useRereadOn } from '../task/reread-on.ts';
import { pathTo } from '../../routes.ts';
import { useSharedTaskPins, TaskPinsNotice } from '../task/task-pins-context.tsx';
import {
  decodeBoardAddress,
  boardBody,
  retainBoardScope,
  type BoardAddress,
} from './scoped-board.ts';
import type { useProjectBoardAddress } from './board-address.ts';
import {
  boardAdmission,
  scopedBoardRows,
  revealedBoardQuery,
  boardReading,
} from './scoped-board-rows.ts';
import { BoardCustody } from './board-custody.tsx';
import { useBoardTarget } from './scoped-board-read.ts';
import { todayOn } from '../task/due-dates.ts';
import { NO_CLIENTS, clientNamesOf, doorClients } from './client-names.ts';
import { useBoardWidths, type BoardWidths } from './board-widths.ts';
import { useCollapsedGroups } from './collapsed-groups.ts';
import { useAskedAssignees } from './asked-assignees.ts';
import { useBoardVocabulary } from './board-vocabulary.ts';
import { useProjectClient } from './project-client.ts';
import { ProjectsToolbar } from './ProjectsToolbar.tsx';
import { useRowBin } from './row-bin.tsx';
import { BoardSaid, useAssignmentSaid } from './BoardSaid.tsx';
import type { OperationsClient } from '../../operations/client.ts';

const NONE: readonly ClientView[] = [];

export interface ProjectsProps {
  readonly canFileTask?: boolean;
  readonly client: OperationsClient;
  readonly grantKey: string;
  /** Goes to an address inside the application. */
  readonly navigate: (path: string) => void;
  /** The dock task panel (MP-4-8): rows open beside the board through it. Absent, they open the task page. */
  readonly taskPanel?: BoardPanelHost;
  /** The whole address the board is drawn at, the page's or a panel's place; its query is the view. */
  readonly address?: string;
  /** Drawn in a dock panel: the view stays the panel's own, and the page's address is left alone. */
  readonly inPanel?: boolean;
  /** The batches restored on the Deleted tab, whose Undo here is spent. */
  readonly restored?: ReadonlySet<string>;
}

export function ProjectBoard(
  props: Omit<ProjectsProps, 'navigate'> & {
    readonly hidden: boolean;
    readonly place: ReturnType<typeof useProjectBoardAddress>;
    /** Where the page's own New task is drawn; null while it is not. */
    readonly toolbar: HTMLElement | null;
  },
): ReactElement {
  // Above the keyed read, so a new place or reread keeps the widths already read.
  const widths = useBoardWidths(props.client, props.grantKey);
  const place = props.place;
  const scope = decodeBoardAddress(place.query);
  if (scope.kind === 'invalid')
    return (
      <>
        <ProjectsToolbar
          target={props.toolbar}
          canFileTask={props.canFileTask === true}
          address={place.view}
          admitted={false}
        />
        <p role="alert">{scope.reason}</p>
      </>
    );
  return (
    <ProjectBoardRead
      key={`${props.grantKey}:${JSON.stringify(boardBody(scope))}:${String(place.generation)}`}
      {...props}
      scope={scope}
      place={place}
      widths={widths}
    />
  );
}
function ProjectBoardRead(
  props: Omit<ProjectsProps, 'navigate'> & {
    readonly hidden: boolean;
    readonly scope: BoardAddress;
    readonly place: ReturnType<typeof useProjectBoardAddress>;
    readonly widths: BoardWidths;
    readonly toolbar: HTMLElement | null;
  },
): ReactElement {
  const client = props.client;
  const pins = useSharedTaskPins();
  const { timer, state: timerState } = useTimerState();
  const mayStopTimer = useMayStopTimer(timerState);
  const assignments = useAssignments(client, props.grantKey);
  const groups = useCollapsedGroups(props.grantKey);
  // The row open beside the board and the door it was opened by (MP-5-8).
  const [opened, setOpened] = useState<RowOpened | null>(null);
  const panel = props.taskPanel;

  const read = useBoardProjectionRead<TaskBoardResult>(client, {
    grantKey: props.grantKey,
    run: () => client.read<TaskBoardResult>('task.board', boardBody(props.scope)),
    isEmpty: (value) => value.tasks.length === 0,
    deps: [client],
    // Drawn at once when Tasks is come back to (#2596): the same view's board only.
    keep: `task.board ${JSON.stringify(boardBody(props.scope))}`,
  });
  const { state, reload, refresh } = read;
  const bin = useRowBin(client, reload, props.restored);
  // A change made in the panel is the board's next read, as it is the task page's.
  useRereadOn(panel?.changes ?? 0, reload);
  useRereadOn(timerState.changed, reload);
  useRereadOn(assignments.state.changed, refresh);
  // Same-grant empty rereads retain filters (#902); a new reader opens its own empty state.
  const [drew, setDrew] = useState<string | null>(null);
  useEffect(() => {
    if (state.outcome === 'ready') setDrew(state.grantKey);
    else setDrew((before) => (before === state.grantKey ? before : null));
  }, [state]);
  const board: ReadState<TaskBoardResult> =
    state.outcome === 'empty' && drew === state.grantKey ? { ...state, outcome: 'ready' } : state;
  const grantKey = props.grantKey;
  const edits = useBoardEditRead(client, grantKey, refresh);
  const assigned = useAssignmentSaid(assignments.state);

  const query = props.place.query;
  const vocabulary = useBoardVocabulary(client, grantKey, props.scope, query, panel?.changes ?? 0);
  const { people, reached, named } = vocabulary;
  const persons = people.state.outcome === 'ready' ? people.state.value.persons : null;
  const clients = useMemo(
    () => (reached.own ? clientNamesOf(reached.state, query) : null),
    [reached.own, reached.state, query],
  );
  const { scopedView, personRequired, chips, answer, denied, admitted } = boardAdmission(
    props.scope,
    state,
    people,
    reached,
  );
  const rows =
    answer === null || !admitted
      ? []
      : scopedBoardRows(answer.tasks, props.scope, chips ?? [], todayOn(new Date()));
  const boardQuery = revealedBoardQuery(props.place.view, rows, props.scope.target);
  const asked = useAskedAssignees(
    props.place.view,
    { tasks: answer?.tasks ?? [], viewer: answer?.viewer ?? null, denied },
    people.state,
  );
  const wrap = useBoardTarget(rows, props.scope.target, props.place.generation, props.hidden);
  const reading = admitted && chips !== null ? boardReading(props.scope, chips, rows) : null;
  const waiting = rows.reduce((sum, task) => sum + (task.todo?.waitingComments ?? 0), 0);
  // The doors carry the view the board shows now, and name a Client filter's client and
  // the selected project's own, only while the board admits the reader.
  const known = useMemo(
    () => (admitted ? doorClients(reached.state, answer?.tasks ?? []) : NONE),
    [reached.state, admitted, answer],
  );
  // Every break the admission took, counted as it landed: the board's, and a scoped view's vocabulary's.
  const breaks = read.breaks + (scopedView ? people.breaks + reached.breaks : 0);
  const admission = {
    admitted,
    denied,
    answered: answer !== null,
    opening: opensRead(state),
    breaks,
  };
  const project = useProjectClient(client, grantKey, query, admission, panel?.changes ?? 0);
  const door = {
    address: props.place.view,
    canFileTask: props.canFileTask === true,
    clients: known,
    project: project.client,
    admitted: admitted && project.settled,
  };
  const noTasks = <NoTasks {...door} />;
  const empty = scopedView ? <></> : noTasks;
  const drawn =
    admitted &&
    asked !== null &&
    (scopedView || board.outcome !== 'empty') &&
    (!named || clients !== null);

  return (
    <div className="stack" ref={wrap}>
      <ProjectsToolbar
        target={props.toolbar}
        canFileTask={door.canFileTask}
        address={door.address}
        clients={known}
        project={project.client}
        admitted={door.admitted}
      />
      {reading === null ? null : <p data-board-reading>{reading}</p>}
      {props.scope.client === undefined || waiting === 0 ? null : (
        <p data-board-waiting-count>
          {waiting} {waiting === 1 ? 'message' : 'messages'} waiting on us
        </p>
      )}
      <TaskPinsNotice />
      {bin.drawn}

      <BoardSaid words={[assigned.said, edits.said, props.widths.because]} />
      {personRequired &&
      (people.state.outcome === 'denied' || people.state.outcome === 'unavailable') ? (
        <RecordState state={people.state} subject="person list" onRetry={people.reload}>
          {() => null}
        </RecordState>
      ) : null}
      {reached.state.outcome === 'denied' || reached.state.outcome === 'unavailable' ? (
        <RecordState state={reached.state} subject="client list" onRetry={reached.reload}>
          {() => null}
        </RecordState>
      ) : null}
      {/* Checked custody withdraws the board while preserving its unsent editor and focus. */}
      <RecordState state={board} subject="board" onRetry={reload} keep empty={empty}>
        {() => null}
      </RecordState>
      <BoardCustody drawn={drawn} clear={denied}>
        {answer === null ? null : (
          <>
            <AssignmentRecoveries custody={assignments.custody} tasks={admitted ? rows : []} />
            <BoardEditRecoveries custody={edits.custody} tasks={admitted ? rows : []} />
            <ProjectsBoard
              collapsedGroups={groups.collapsed}
              onToggleGroup={groups.toggle}
              review={(reviewRows) => (
                <ReviewOverview
                  rows={reviewRows}
                  snapshot={answer}
                  client={client}
                  grantKey={props.grantKey}
                  taskPanel={panel}
                  changes={panel?.changes ?? 0}
                />
              )}
              toolbar={props.inPanel !== true}
              // A new place is a new view: the board opens on it afresh.
              hidden={props.hidden}
              widths={props.widths.widths}
              onWidths={props.widths.onWidths}
              // A task with subtasks draws its Estimates and Actual as totals.
              rows={withSubtaskTotals(
                rows.map((task) =>
                  Object.assign(rowOf(task), {
                    starred: pins?.pinnedIds.includes(task.id) ?? false,
                  }),
                ),
              )}
              withheld={admitted ? (answer.withheld ?? 0) : 0}
              changedAt={admitted ? (answer.changedAt ?? null) : null}
              stages={STAGES}
              viewer={admitted ? (answer.viewer ?? null) : null}
              {...(answer.owed === undefined ? {} : { owed: admitted ? answer.owed : 0 })}
              href={(row) => pathTo('agency:task-detail', { key: row.key })}
              actions={{
                ...rowActions({
                  client,
                  assignment: assignments.custody,
                  edits: edits.custody,
                  people: persons,
                  timer,
                  mayStopTimer,
                  href: (key) => pathTo('agency:task-detail', { key }),
                  reload,
                  onSettled: assigned.onSettled,
                  ...(panel === undefined ? {} : { panel: { host: panel, opened, setOpened } }),
                }),
                ...bin.actions,
              }}
              address={boardQuery}
              {...(props.scope.target === undefined ? {} : { target: props.scope.target })}
              clients={clients ?? NO_CLIENTS}
              asked={asked ?? []}
              nothing={noTasks}
              onAddress={(next) => props.place.write(retainBoardScope(query, next))}
            />
          </>
        )}
      </BoardCustody>
    </div>
  );
}
