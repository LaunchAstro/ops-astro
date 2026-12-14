// SPDX-License-Identifier: AGPL-3.0-only
//
// What a Projects board row does (MP-5-9, MP-5-10), as commands. The tick is
// the one completion transition, `task.complete` or `task.reopen`, never a
// second one; a rename is `task.update` on the title. The cell editors send
// `task.assign`, `task.update` on the due date and on the estimate (MP-4-8,
// offering the task panel's choices) and `task.set_stage`; the
// assignee editor offers the people `person.list` answers, and none while
// that read has not answered, then the reader's own agents for the row
// (Assign to AI, `task.assign` with `agent`). Each is sent at the revision of
// the row it was made on (a rename, the row it opened on), so a change made
// elsewhere since is refused as stale rather than overwritten, and every outcome re-reads the board. A
// refusal or an unknown outcome is said in the server's words above the board
// (`onSettled`), so a change that did not land is never dropped in silence. A
// plain click opens the task beside the board in the dock task panel
// (MP-4-8), or its page where the screen has no panel; a plain click on the
// task the panel already shows goes to its full page (50bf).
// The hover box's timer starts the reader's own clock with `time.start`
// (MP-4-6, U19), the one clock the task page's time section also reads; the
// row it runs on is marked, and its Stop sends `time.stop` through that clock.
// `dueTone` judges a due date against the reader's own day.

import type { BoardRow, ProjectRow, RowActions } from '@launchastro/ui';
import type { BoardTask, PersonView } from '../../../../packages/core-wire/src/index.ts';
import type { AssignmentCustody, AssignmentFields } from './task/assignment-custody.ts';
import type { BoardEditCustody } from './projects/board-edit-custody.ts';
import type { BoardEditIntent } from './projects/board-edit-attempt.ts';
import type { TaskTimer } from './task/task-timer.ts';
import type { OperationsClient } from '../operations/client.ts';
import { assignmentSender, boardEditSender } from './projects/board-settlement.ts';
import { titleOf } from '../views/task-title.ts';
import { ESTIMATE_CHOICES } from './task/estimates.ts';
import {
  TASK_STAGES,
  TASK_CATEGORIES,
  isInProductLink,
} from '../../../../packages/core-wire/src/index.ts';

/** The Stage column's vocabulary and the stage editor's choices, in the list's order. */
export const STAGES = TASK_STAGES.list().map((stage) => stage.label);

/**
 * What the board needs of the dock task panel's host (the application's
 * `TaskPanelHost`, MP-4-8): open a task by a door, and the count of changes
 * made in it. Declared here so the board does not import the registry that
 * imports it.
 */
export interface BoardPanelHost {
  readonly open: (
    taskKey: string,
    door: 'open' | 'reply' | 'add-first' | 'agent',
    tab?: 'all',
    beside?: boolean,
  ) => void;
  readonly changes: number;
  /** The key of the task the panel shows now, or null when it shows none (50bf). */
  readonly showing?: string | null;
}
/** The row open beside the board, and the door it was opened by. */
export interface RowOpened {
  readonly id: string;
  readonly door: 'open' | 'reply' | 'add-first';
  readonly origin?: 'row';
}

/** The person assigned, or the agent holding the task (drawn as AI). */
export function assigneeOf(task: BoardTask, agent: BoardTask['agent']): ProjectRow['assignee'] {
  if (agent !== null) return { id: agent.agentId, name: agent.name, agent: true };
  return task.assignee === null
    ? null
    : { id: task.assignee.personId, name: task.assignee.name, agent: false };
}

export function rowActions(options: {
  readonly client: OperationsClient;
  /** The people the assignee editor offers; null while unknown, and then no assignee editor. */
  readonly people: readonly PersonView[] | null;
  readonly assignment?: AssignmentCustody;
  readonly edits?: BoardEditCustody;
  readonly timer?: TaskTimer | null;
  readonly href: (key: string) => string;
  readonly reload: () => void;
  /** Each write's outcome: what the board says about it, or null once one lands. */
  readonly onSettled: (refused: string | null) => void;
  /** The dock task panel, which rows open beside the board (MP-5-8, CS-5.14). */
  readonly panel?: {
    readonly host: BoardPanelHost;
    readonly opened: RowOpened | null;
    readonly setOpened: (opened: RowOpened) => void;
  };
}): RowActions {
  const send = boardEditSender(options);
  const assign = assignmentSender(options);
  return {
    onTick: (row, done) =>
      send(
        row,
        done
          ? { command: 'task.complete', body: { recordId: row.id } }
          : {
              command: 'task.reopen',
              body: { recordId: row.id, reason: 'Reopened from the Tasks board' },
            },
      ),
    onRename: (row, title) =>
      send(row, { command: 'task.update', body: { recordId: row.id, fields: { title } } }),
    ...openers(options),
    // No revision: a time entry is its own record, not a change to the task.
    ...timerAction(options.timer),
    ...cellActions(options.people, send, assign),
  };
}

function timerAction(timer: TaskTimer | null | undefined): RowActions {
  if (timer === null || timer === undefined) return {};
  const { attempt, binding } = timer.snapshot();
  if (binding !== null) {
    const timing = { timing: binding.task.id };
    return attempt === null ? { ...timing, onStopTimer: (row) => timer.stop(row.id) } : timing;
  }
  if (attempt !== null) return {};
  return { onStartTimer: (row) => timer.start({ id: row.id, key: row.key, title: row.name }) };
}

/** The cell editors' commands (MP-5-10): assignee, due date, stage and estimate, each at the board's revision. */
function cellActions(
  people: readonly PersonView[] | null,
  send: (row: ProjectRow, intent: BoardEditIntent) => boolean,
  assign: (row: ProjectRow, fields: AssignmentFields) => void,
): RowActions {
  return {
    ...(people === null
      ? {}
      : {
          people: people.map((person) => ({ id: person.personId, name: person.name })),
          onAssign: (row, assignee) => {
            assign(row, { assignee });
          },
          // Assign to AI: one of the reader's own agents the row offers.
          onAssignAgent: (row, agent) => {
            assign(row, { agent });
          },
        }),
    onDue: (row, due) =>
      send(row, { command: 'task.update', body: { recordId: row.id, fields: { due } } }),
    onStage: (row, stage) => {
      // The board draws labels; the task stores the stage's id.
      return send(row, {
        command: 'task.set_stage',
        body: { recordId: row.id, fields: { stage: TASK_STAGES.idOf(stage) } },
      });
    },
    estimates: ESTIMATE_CHOICES,
    onEstimate: (row, minutes) => {
      return send(row, {
        command: 'task.update',
        body: { recordId: row.id, fields: { estimated_minutes: minutes } },
      });
    },
  };
}

/**
 * Opening a row: beside the board in the dock task panel when the page has
 * one, the name to the task and the comment badge to its conversation on
 * All, which holds both a client's messages and the mentions the badge
 * counts (P-36); without a panel the name opens the task page.
 */
function openers(options: {
  readonly href: (key: string) => string;
  readonly panel?: {
    readonly host: BoardPanelHost;
    readonly opened: RowOpened | null;
    readonly setOpened: (opened: RowOpened) => void;
  };
}): RowActions {
  const panel = options.panel;
  if (panel === undefined) {
    return {
      onOpen: (row) => {
        window.location.assign(options.href(row.key));
      },
    };
  }
  return {
    onOpen: (row, beside = false, origin) => {
      panel.setOpened({ id: row.id, door: 'open', ...(origin === undefined ? {} : { origin }) });
      if (beside) panel.host.open(row.key, 'open', undefined, true);
      else panel.host.open(row.key, 'open');
    },
    onAddSubtask: (row, beside = false) => {
      panel.setOpened({ id: row.id, door: 'add-first' });
      if (beside) panel.host.open(row.key, 'add-first', undefined, true);
      else panel.host.open(row.key, 'add-first');
    },
    onOpenComments: (row) => {
      panel.setOpened({ id: row.id, door: 'reply' });
      panel.host.open(row.key, 'reply', 'all');
    },
    ...(panel.opened === null ? {} : { opened: panel.opened }),
    // The task the panel shows: a plain click on its row goes to the full page (50bf).
    ...(panel.host.showing === undefined || panel.host.showing === null
      ? {}
      : { showing: panel.host.showing }),
  };
}

const pad = (n: number): string => String(n).padStart(2, '0');

/**
 * Overdue, today or later, judged against the reader's own calendar day.
 *
 * The stored date part is the day the person picked in a local date input
 * (task/DetailsForm.tsx), so "today" is the local day too. Taking it from
 * `toISOString()` would be the UTC day, which in Australia lags the local one
 * for the first ten hours of every morning and draws yesterday's work as due
 * today.
 */
export function dueTone(iso: string | null, now: Date = new Date()): BoardRow['due'] {
  if (iso === null) return null;
  const today = `${String(now.getFullYear())}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const day = iso.slice(0, 10);
  if (day < today) return 'past';
  return day === today ? 'today' : 'later';
}

/** One task from the read as a Projects board row (MP-5-8). */
/**
 * A board row as `task.board` sends it with its place in the task tree: the
 * parent it sits under when that parent is served too, and `context` on a
 * parent served only for a matched subtask under it.
 */
export type TreeTask = BoardTask & { readonly parent?: string; readonly context?: true };

export function rowOf(task: TreeTask): ProjectRow {
  // A read from a server that predates Assign to AI, the category or the
  // comment counts carries none of them: none.
  const read: Partial<Pick<BoardTask, 'agent' | 'myAgents' | 'category' | 'comments' | 'client'>> =
    task;
  const agent = read.agent ?? null;
  const category = read.category ?? null;
  return {
    id: task.id,
    key: task.key,
    name: titleOf(task.title),
    revision: task.revision,
    rank: { number: task.rank.number, calc: task.rank.calc },
    starred: false,
    // The client by name where the reader reaches it (C32's rule); a server
    // that predates it, or a client out of reach, sends none.
    client: read.client?.name ?? null,
    assignee: assigneeOf(task, agent),
    // The agents the reader may hand the task to.
    agents: (read.myAgents ?? []).map((one) => ({ id: one.agentId, name: one.name })),
    // The tick sends an agent's work to review unless it is there.
    toReview:
      agent !== null && task.completedAt === null && task.state?.machineCategory !== 'unstarted',
    due: task.due,
    completed: task.completedAt !== null,
    stage: task.stage === null ? null : TASK_STAGES.labelOf(task.stage),
    status: task.state?.label ?? 'No state',
    statusPosition: task.statePosition,
    // A run awaiting approval is the one wait the read carries; the banner
    // prints the mockup's word for it (B-21).
    waitReason: task.waitReason === 'needs_approval' ? 'approval' : null,
    // The stored category by its label (TASK_CATEGORIES); a value outside
    // the list draws as stored, and none offers no chip (P-13).
    category: category === null ? null : TASK_CATEGORIES.labelOf(category),
    awaitingDecision: task.awaitingDecision,
    estimate:
      task.estimateMinutes === null ? null : { kind: 'time', minutes: task.estimateMinutes },
    // The time logged on the task (MP-4-6); none logged draws a dash.
    actual: task.actualMinutes > 0 ? { kind: 'time', minutes: task.actualMinutes } : null,
    // A stored link that is not an address inside the product is never a
    // door (MP-4-12); the door is then the task's own page.
    ...(isInProductLink(task.pageLink) ? { page: task.pageLink } : {}),
    // The reader's own waiting client signals and mentions (MP-5-8).
    comments: read.comments ?? { client: 0, mentions: 0, latest: null },
    // The parent a subtask is drawn under, and a parent drawn only for a match below it.
    ...(task.parent === undefined ? {} : { parent: task.parent }),
    ...(task.context === true ? { context: true as const } : {}),
  };
}
