// SPDX-License-Identifier: AGPL-3.0-only
//
// `/task/:key`. One task, everything the slice can do to it, and the revision
// it is all happening against.
//
// **The revision is on the screen.** Every write carries the revision the edit
// was made against, and a person who can see it can tell a stale screen from a
// current one without reloading. It is also what makes `VERSION_STALE`
// legible when it arrives (N5).
//
// **Each field goes out through the operation that owns it.** Title and due
// date through `task.update`, the assignee through `task.assign`, the state
// through `task.start`/`task.complete`/`task.reopen`. That mapping is the
// server's, from the field definitions; this screen honours it rather than
// enforcing it — the generic submission module sends what it is given, so a
// protected field posted to the wrong operation is refused by the server and
// the refusal is what a person reads (N3).
//
// **An unsaved edit is resolved, never merged.** Typing kept alive across a
// refresh has more than one way to be lost or to overwrite somebody else, so
// this screen does not merge. While
// the title or due date is unsaved the screen has one question on it — Save or
// Discard — and assignment, the lifecycle buttons and Refresh are disabled
// until it is answered. Nothing reads a draft across a refresh because no
// refresh can start while one exists.
//
// **A draft remembers where it started.** It records the revision and the field
// values it began from, and its save sends *that* revision as
// `expectedRevision`. A concurrent writer who moved the record on gets the
// server's `VERSION_STALE` and the person is shown a conflict to resolve,
// rather than their form quietly carrying a revision it was never checked
// against and erasing the other writer's field.
//
// **A save whose answer was lost is sent again as the same attempt.** The
// draft holds the `operationId` of a save whose outcome is unknown, with the
// generation it was for, and a Save of that same generation resends it. The
// server replays a known attempt without comparing the revision
// (`docs/local/API.md`, "A replay of a stored success"), so a save that did
// commit is answered as the success it was rather than as `VERSION_STALE`,
// which this page would draw as somebody else's change. A keystroke is a new
// generation and so a new attempt.
//
// Comment and proposal drafts survive ordinary rereads through their held state.
// Live and timer rereads also preserve mounted inputs, focus and caret. A stale
// comment rereads its revision; these drafts do not prevent that refresh.
//
// **Nothing is editable while its own request is in flight.** The inputs are
// disabled for the length of a save, and a settlement clears only the exact
// draft generation it submitted, so a slow response cannot delete newer typing.
//
// **Comments are the server's list, and the screen never adds to it**
// (`task/Comments.tsx`). A screen that appended the comment it had just sent
// would be drawing a row that may never have been stored, which is B7's
// failure in a friendlier costume.
//
// **The proposals are one answer, and the decision carries the version out of
// it.** `task.read` brings the proposal projection with the task, so the
// `versionId` the approve control sends is the version whose evidence and digest
// are on the screen beside it. A refused decision is quoted and then the task is
// read again, and the refusal text is held here rather than inside the proposals
// view because the reread unmounts everything under the read state.
//
// **A refused comment is asked once** (`task/Comments.tsx`), so a member
// without the grant is not invited to be refused over and over. The refusal is
// held here, as the decision note is, so an unrelated write's reread does not
// open the box again. The propose form's refusal is held the same way.
//
// **Only a stale save of the draft is drawn as a draft conflict.** A stale
// lifecycle or assignee press had nothing unsaved in it, so it is quoted as the
// server's `VERSION_STALE` and the task is read again, and the quote is held
// here because that reread unmounts the page below the read.
//
// **The page shows one side of the task at a time** (MP-4-3,
// `task/Perspectives.tsx`): Team holds the person's work (the lifecycle, the
// assignee, the details, subtasks, time, comments and history) and Agent the
// proposals and their gates. Both panes stay mounted, so a draft typed on one
// survives a switch, and the side showing is held above the read like the
// refusals below, so a write's reread does not jump back to Team.
//
// **A reader outside the business gets the shared view, not this page with
// holes in it.** Its `task.read` answers `sharedTask` instead of `task`, and
// that key alone picks `SharedTaskDetail`: the screen never guesses from a
// role, never builds a task out of the projection, and never reads anything
// else to fill it. Refresh and the denied state are shared by both, so a
// revoked share empties the page the same way a revoked grant does.

import {
  SplitTaskPage,
  type SplitPageOptions,
  type SplitPageState,
} from './task/SplitTaskPage.tsx';
import { BinReceipt, type DeletedTaskReceipt } from './task/BinReceipt.tsx';
import { Icon, usePageToolbar } from '@launchastro/ui';
import { createPortal } from 'react-dom';
import { useAssignments } from './task/assignment-context.tsx';
import { PageAssignment } from './task/PageAssignment.tsx';
import { useRereadOn } from './task/reread-on.ts';
import { useUnansweredReread } from './task/unanswered-reread.ts';
import { usePageDuplicate } from './task/client-seam.ts';
import { useHeld } from './task/held-state.ts';
import { timerScreen, useTimerRead, useTimerRefresh } from './task/task-timer-context.tsx';
import { useRef, useState, type FormEvent, type ReactElement, type RefObject } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { CallResult, OperationsClient, WireRefusal } from '../operations/client.ts';
import type {
  PersonListResult,
  QueueResult,
  TaskReadResult,
} from '../../../../packages/core-wire/src/index.ts';
import { useLiveRefresh } from '../data/live-refresh.ts';
import { useRead, type UseReadLive, type UseReadResult } from '../data/use-read.ts';
import type { ReadState } from '../data/authorised-read.ts';
import { hubOf } from '../data/live.ts';
import { taskDependencyAdmission, useTaskDependencies } from '../data/board-live.ts';
import { usePresence } from '../data/presence.ts';
import { TaskPresence, useShowOnPage } from '../views/presence.tsx';
import { useFreshOnPage } from '../views/freshness.tsx';
import { useFailedTaskReads, usePaneSay, type HeldWords } from '../views/pane-words.ts';
import type { DecisionNote } from '../views/proposals.tsx';
import { keepsClosure } from '../views/gate-controls.tsx';
import { ConflictNotice, MovedNotice, UnsavedBar, changedSince } from './task/Notices.tsx';
import { TaskHeader } from './task/Header.tsx';
import { TaskFacts } from './task/Facts.tsx';
import { TaskUnknown } from './task/Absent.tsx';
import { statesOf, withPageDefaults } from './task/read-defaults.ts';
import {
  PanelDoorButton,
  perspectiveCounts,
  Perspectives,
  stepMarks,
  type PanelOpener,
  type Perspective,
} from './task/Perspectives.tsx';
import { StepTitleHeld, TeamSubtasks } from './task/Subtasks.tsx';
import {
  HeldOperations,
  KeepTaskRead,
  useKeepTaskRead,
  type Held,
} from './task/held-operations.ts';

import type { ProposeDraft, TopUpNote } from '../views/propose-form.tsx';
import { useTaskExecution } from '../views/task-execution.ts';
import { AgentSide } from './task/AgentSide.tsx';
import { RecordState } from '../views/record-state.tsx';
import { submitEdit } from '../records/submit.ts';
import { useCommand } from '../records/use-command.ts';
import { SharedTaskDetail } from './SharedTaskDetail.tsx';
import { Comments, type CommentDraft } from './task/Comments.tsx';
import type { RowEdit } from './task/Thread.tsx';
import { DetailsForm } from './task/DetailsForm.tsx';
import { DescriptionSection } from './task/Writing.tsx';
import { History } from './task/History.tsx';
import { Outages } from './task/Outages.tsx';
import { DeleteTask } from './task/DeleteTask.tsx';
import { useLinkedMessage } from './task/linked-message.ts';
import { DeleteRequest } from './task/DeleteRequest.tsx';
import { PageWrites } from '../records/page-writes.ts';
import { Lifecycle, type LifecycleCommand } from './task/Lifecycle.tsx';
import { PageStatus } from './task/StatusField.tsx';
import { ScoreFields } from './task/ScoreFields.tsx';
import { useTaskOpened } from './task/task-opened.ts';

import type { Draft, DraftBase, LoadedProps } from './task/loaded-props.ts';
export type { LoadedProps } from './task/loaded-props.ts';

export interface TaskDetailProps extends SplitPageOptions {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly taskKey: string;
  /** The page's address; what follows its `#` names the message to open at (#4055). */
  readonly address?: string;
  /** The dock task panel's opener, where edits happen (MP-4-8). Absent, a door cannot be pressed. */
  readonly onOpenPanel?: PanelOpener;
  readonly onOpenTask?: ((key: string, origin?: HTMLElement) => void) | undefined;
  /** The host's count of changes made in the panel: a new count reads the task again (MP-4-8). */
  readonly changes?: number;
}

/**
 * timerScreen keys the page by task and grant, before any read. A route to
 * another task, person or business starts empty so React cannot commit the
 * previous task's run map, receipts or inspector under the new authority.
 */
export function TaskDetailScreen(props: TaskDetailProps): ReactElement {
  return timerScreen(props, <TaskPage {...props} />);
}

function TaskPage(props: TaskDetailProps): ReactElement {
  const client = props.client;
  const split = import.meta.env.VITE_OPS_TASK_SPLIT === 'true';
  const hub = hubOf(client);
  const timerRead = useTimerRead(client, props.taskKey);
  const assignments = useAssignments(client, props.grantKey);
  const [draft, setDraft] = useState<Draft | null>(null);
  // Lost writes' operation ids, kept above the read for this task and grant (#461).
  const operations = useRef<Held>({});
  const { state, reload, live, refresh, own } = useRead<TaskReadResult>({
    grantKey: props.grantKey,
    run: timerRead.run,
    deps: [props.taskKey],
    live: {
      hub,
      floor: false,
      topic: (read) => ('task' in read ? `task:${read.task.id}` : undefined),
    },
  });
  const timerRefresh = useTaskRereads(
    props,
    { state, reload, refresh, own },
    timerRead.changed,
    assignments.state.changed,
  );
  // Drafts outlive ordinary rereads; live and timer rereads also preserve mounted
  // inputs. A different task, grant or denied read still drops the prior authority.
  const identity = `${props.grantKey}\u0000${props.taskKey}`;
  const denied = state.outcome === 'denied';
  const [bin, setBin] = useHeld<DeletedTaskReceipt>(
    identity,
    denied && state.refusal.code !== 'NOT_FOUND',
  );
  if (draft !== null && (draft.identity !== identity || denied)) setDraft(null);
  const held = draft !== null && draft.identity === identity ? draft : null;

  // **A refused decision is remembered above the read, for one task under one
  // grant.** A reread unmounts everything below `RecordState`, so a refusal held
  // in the proposals view would go with the version it was about, and the screen
  // say nothing about why. It is dropped when the task or the reader changes, as
  // a draft is. The other refusals, a stale press's quote and unsent words (the
  // subtask box's too) are held the same way.
  const [note, setNote] = useHeld<DecisionNote>(identity, denied, keepsClosure);
  const [commentRefusal, setCommentRefusal] = useHeld<string>(identity, denied);
  const [proposeRefusal, setProposeRefusal] = useHeld<string>(identity, denied);
  const [moved, setMoved] = useHeld<string>(identity, denied);
  const [commentDraft, setCommentDraft] = useHeld<CommentDraft>(identity, denied);
  const [commentEdit, setCommentEdit] = useHeld<RowEdit>(identity, denied);
  const [proposeDraft, setProposeDraft] = useHeld<ProposeDraft>(identity, denied);
  const [topUpNote, setTopUpNote] = useHeld<TopUpNote>(identity, denied);
  const read = state.outcome === 'ready' && 'task' in state.value ? state.value.task : undefined;
  useTaskOpened(client, props.grantKey, read);
  const failed = useFailedTaskReads(client.businessKey, [props.taskKey, read?.id, read?.key]);
  const say = usePaneSay(useHeld<HeldWords>(identity, denied), failed);
  const [perspective, setPerspective] = useHeld<Perspective>(identity, denied);
  const [showAllTime, setShowAllTime] = useHeld<boolean>(identity, denied);
  const [showFinished, setShowFinished] = useHeld<boolean>(identity, denied);
  const [stepTitle, setStepTitle] = useHeld<string>(identity, denied);
  const [keep, setStepUp, setTopUpStepUp] = useKeep(held, identity, denied);
  // An open time note keeps the page drawn through its save's reread.
  const editing = useKeepTaskRead();
  const view: TaskReadViewProps = {
    linked: useLinkedMessage(props.address),
    split,
    duplicate: usePageDuplicate(client, denied),
    bin,
    onBin: setBin,
    layoutStore: props.layoutStore,
    dockHistory: props.dockHistory,
    onNewTask: props.onNewTask,
    client,
    grantKey: props.grantKey,
    draft: held,
    note,
    onDecided: setNote,
    say,
    commentRefusal,
    onCommentRefused: setCommentRefusal,
    proposeRefusal,
    onProposeRefused: setProposeRefusal,
    moved,
    onMoved: setMoved,
    commentDraft,
    onCommentDraft: setCommentDraft,
    commentEdit,
    onCommentEdit: setCommentEdit,
    proposeDraft,
    onProposeDraft: setProposeDraft,
    topUpNote,
    onTopUpNote: setTopUpNote,
    perspective: perspective ?? 'team',
    onPerspective: setPerspective,
    showAllTime: showAllTime ?? false,
    onShowAllTime: setShowAllTime,
    showFinished,
    onShowFinished: setShowFinished,
    stepTitle,
    onStepTitle: setStepTitle,
    onOpenPanel: props.onOpenPanel,
    onOpenTask: props.onOpenTask,
    ...draftCallbacks(identity, setDraft),
    onDiscard: () => {
      setDraft(null);
      reload();
    },
    onChanged: reload,
    onStepUp: setStepUp,
    onTopUpStepUp: setTopUpStepUp,
  };
  const page = (
    <div className="stack">
      {split ? null : (
        <RefreshRow held={held !== null} outcome={state.outcome} onRefresh={reload} />
      )}
      {/*
        An id nothing is filed under is said as that, quoting the id as typed
        (MP-4-1). Every other refusal is the denied state, quoting its code.
      */}
      {state.outcome === 'denied' && state.refusal.code === 'NOT_FOUND' ? (
        <AbsentTask
          client={client}
          bin={split ? bin : null}
          operations={operations.current}
          typed={props.taskKey}
          refusal={state.refusal}
          onBin={setBin}
          onChanged={reload}
        />
      ) : (
        <HeldOperations value={operations.current}>
          <RecordState
            state={state}
            subject="task"
            onRetry={reload}
            keep={keep || live || timerRefresh || editing.kept}
          >
            {(value) => taskReadView(value, view)}
          </RecordState>
        </HeldOperations>
      )}
    </div>
  );
  return <KeepTaskRead value={editing.take}>{page}</KeepTaskRead>;
}

/**
 * What has the page read its task again: its live topics, a change made in the
 * dock, the timer, an assignment, and an answer that never came. The answer is
 * the timer's, which keeps the page drawn through its own reread.
 */
function useTaskRereads(
  props: TaskDetailProps,
  read: Pick<UseReadLive<TaskReadResult>, 'state' | 'reload' | 'refresh' | 'own'>,
  timerChanged: ReturnType<typeof useTimerRead>['changed'],
  assignmentsChanged: ReturnType<typeof useAssignments>['state']['changed'],
): ReturnType<typeof useTimerRefresh> {
  const { client } = props;
  const { state, reload, refresh, own } = read;
  useLiveRefresh(
    client,
    props.grantKey,
    'account',
    refresh,
    taskDependencyAdmission(state, own) === 'admitted',
  );
  // A change made in the dock is this task read again, so an open edit here stays drawn (#3438).
  useRereadOn(props.changes ?? 0, reload);
  const timerRefresh = useTimerRefresh(timerChanged, state.outcome, reload);
  useTaskDependencies(client, props.grantKey, refresh, taskDependencyAdmission(state, own));
  useRereadOn(assignmentsChanged, refresh);
  useUnansweredReread(state, refresh);
  useFreshOnPage(state, hubOf(client));
  return timerRefresh;
}

/** A missing task shows its deletion receipt only while this page still owns it. */
function AbsentTask(props: {
  readonly client: OperationsClient;
  readonly bin: DeletedTaskReceipt | null;
  readonly operations: Held;
  readonly typed: string;
  readonly refusal: WireRefusal;
  readonly onBin: (bin: DeletedTaskReceipt | null) => void;
  readonly onChanged: () => void;
}): ReactElement {
  return props.bin === null ? (
    <TaskUnknown typed={props.typed} refusal={props.refusal} />
  ) : (
    <HeldOperations value={props.operations}>
      <BinReceipt
        client={props.client}
        bin={props.bin}
        absent
        onRestored={() => {
          props.onBin(null);
          props.onChanged();
        }}
      />
    </HeldOperations>
  );
}

type TaskReadViewProps = Omit<LoadedProps, 'task' | 'taskRead' | 'states'> &
  SplitPageOptions &
  SplitPageState & { readonly split: boolean };

/** Only an owning answer supplies task fields; a shared answer keeps its own view. */
function taskReadView(value: TaskReadResult, props: TaskReadViewProps): ReactElement {
  return 'sharedTask' in value ? (
    <SharedTaskDetail task={value.sharedTask} />
  ) : (
    <LoadedView
      {...props}
      task={withPageDefaults(value.task)}
      taskRead={value.task}
      states={statesOf(value)}
    />
  );
}

function LoadedView(
  props: LoadedProps & SplitPageOptions & SplitPageState & { readonly split: boolean },
): ReactElement {
  return props.split ? <SplitTaskPage {...props} /> : <Loaded {...props} />;
}

/** The draft's callbacks for `Loaded`, bound to one task under one grant. */
function draftCallbacks(
  identity: string,
  setDraft: Dispatch<SetStateAction<Draft | null>>,
): Pick<LoadedProps, 'onAttempt' | 'onDraft' | 'onSaved'> {
  return {
    onAttempt: (attempt) => {
      setDraft((current) =>
        current !== null && current.identity === identity ? { ...current, attempt } : current,
      );
    },
    onDraft: (next, base) => {
      if (next === null) {
        setDraft(null);
        return;
      }
      setDraft((current) =>
        current !== null && current.identity === identity
          ? {
              ...current,
              title: next.title,
              due: next.due,
              generation: current.generation + 1,
            }
          : {
              identity,
              generation: 1,
              base,
              title: next.title,
              due: next.due,
              attempt: null,
            },
      );
    },
    onSaved: (generation) => {
      // Only the generation that was submitted. A save that settles
      // after further typing has answered a question nobody is asking
      // any more, and clearing the newer draft here would make the
      // person's newer text disappear.
      setDraft((current) =>
        current !== null && current.identity === identity && current.generation === generation
          ? null
          : current,
      );
    },
  };
}

/**
 * One answer held above the read, for one task under one grant.
 *
 * Dropped when the task or the grant changes or the read is denied, the same
 * rules the draft follows: it is an answer about one record read under one
 * authority, and it must not outlive either.
 */
/** The task page's Refresh, and why it waits while an edit is unsaved. */
function RefreshRow(props: {
  readonly held: boolean;
  /** The read's outcome: a failed read draws its own Try again. */
  readonly outcome: ReadState<TaskReadResult>['outcome'];
  readonly onRefresh: () => void;
}): ReactElement | null {
  const toolbar = usePageToolbar();
  // The failed read draws its own Try again; a second button above it is the
  // stray one the mockup never draws (UI-TRACK B4).
  if (props.outcome === 'unavailable') return null;
  const content = (
    <>
      {/*
      Refresh sits outside the read's own region on purpose. Inside it, the
      loading rendering replaces the controls, so a person waiting on a slow
      read has nothing to press and the screen can never have two reads in
      flight. Out here it stays pressable while a read is running, which is
      what makes the ordering rule observable in the product rather than only
      in a unit test: press it twice and the answers may come back in either
      order, and the older one must not win.
  
      It is disabled while an edit is unsaved. A refresh is the moment a draft
      and the server's values would have to be reconciled, and this screen
      does not reconcile them — the person does, with the Save or Discard
      choice the form is showing them.
    */}
      <div className="btnrow tpr__refresh">
        <button
          className="btn btn--sm btn--secondary"
          type="button"
          data-refresh="task"
          disabled={props.held}
          onClick={props.onRefresh}
        >
          Refresh
        </button>
        {props.held ? (
          <span className="sbact__meta" data-draft-resolve="why">
            Save or discard your unsaved changes before refreshing.
          </span>
        ) : null}
      </div>
    </>
  );
  return toolbar === null ? content : createPortal(content, toolbar);
}

/**
 * The page kept under a reread: by an unsaved draft, or an open step-up prompt
 * (OW-085.4), the Agent pane's or the top-up's (#1465). Each has its own flag:
 * one closing must not let go of the other.
 */
function useKeep(held: Draft | null, identity: string, denied: boolean) {
  const [stepUp, setStepUp] = useHeld<true>(identity, denied);
  const [topUpStepUp, setTopUpStepUp] = useHeld<true>(identity, denied);
  const kept = held !== null || stepUp !== null || topUpStepUp !== null;
  return [kept, setStepUp, setTopUpStepUp] as const;
}

/** What the task page's writes hand back to the page that draws them. */
interface TaskWrites {
  readonly busy: boolean;
  readonly because: string | null;
  readonly conflict: WireRefusal | null;
  readonly fields: RefObject<HTMLFormElement | null>;
  readonly lifecycle: (command: LifecycleCommand) => void;
  readonly onFields: (event: FormEvent<HTMLFormElement>) => void;
}

/**
 * Every write the task page makes: the lifecycle, the assignee and the
 * details form, through one command state.
 */
function useTaskWrites(
  props: LoadedProps,
  edit: { readonly title: string; readonly due: string; readonly base: DraftBase },
): TaskWrites {
  const { client, task } = props;
  const { title, due, base } = edit;
  // `conflict`: somebody else moved the record on while this edit was being
  // made. The draft stays on the screen (it is the person's work) and the
  // screen asks them to resolve it rather than resending against a revision
  // they never saw. Every other failure is quoted as it arrived.
  //
  // The controls stay on `busy`, not `locked`: this one command state serves
  // several commands (lifecycle, assignment, the details form), and one
  // command's authority refusal must not close the others.
  //
  // `fromFields` records which of them sent the last write, because only a
  // stale save of the draft is a draft conflict. A stale lifecycle or assignee
  // press is quoted above the read (`moved`) and the task is read again.
  const { busy, because: failed, failure, conflict: stale, run: send } = useCommand();
  const [fromFields, setFromFields] = useState(false);
  const conflict = fromFields ? stale : null;
  const because = failure?.kind === 'stale' ? null : failed;
  // The details form itself, so the resolve bar's Save can ask it whether the
  // edit it is about to send is a legal one.
  const fields = useRef<HTMLFormElement>(null);

  /** One place every write lands, so every refusal is shown the same way. */
  const run = (
    work: () => Promise<CallResult<unknown>>,
    settles: number | null = null,
    draftSave = false,
  ): void => {
    if (busy) return;
    setFromFields(draftSave);
    props.onMoved(null);
    send(work, (settlement) => {
      // A draft save's attempt outlives only an unknown outcome. Any answer
      // from the server settles it, and resending it would replay that answer.
      if (draftSave && settlement.kind !== 'unknown') props.onAttempt(null);
      if (settlement.kind === 'stale' && !draftSave) {
        // Nothing unsaved was in this press, so there is nothing to resolve:
        // the server's words are kept across the reread that follows.
        props.onMoved(settlement.because);
        props.onChanged();
        return;
      }
      if (settlement.kind !== 'ok') return;
      if (settles !== null) props.onSaved(settles);
      props.onChanged();
    });
  };

  const lifecycle = (command: LifecycleCommand): void => {
    const body = command === 'task.reopen' ? { reason: 'Reopened from the task page.' } : {};
    run(() =>
      client.mutate(command, { recordId: task.id, ...body }, { expectedRevision: task.revision }),
    );
  };

  const saveFields = (): void => {
    // Both ordinary fields in one edit, through the generic submission module.
    // `due` is sent as null when it has been cleared: an absent field is "do
    // not change" and an explicit null is "there is no due date", and the two
    // are different instructions.
    //
    // The revision is the draft's, not the screen's. That is the whole of the
    // stale-edit protection: an edit begun at revision N is offered at N, and
    // if the record has moved the server says so.
    const generation = props.draft?.generation ?? null;
    const held = props.draft?.attempt ?? null;
    const attempt =
      held !== null && generation !== null && held.generation === generation
        ? held
        : generation === null
          ? null
          : { operationId: client.newOperationId(), generation };
    if (attempt !== null) props.onAttempt(attempt);
    run(
      () =>
        submitEdit(client, {
          command: 'task.update',
          recordId: task.id,
          expectedRevision: base.revision,
          fields: { title, due: due === '' ? null : due },
          ...(attempt === null ? {} : { operationId: attempt.operationId }),
        }),
      generation,
      true,
    );
  };

  /**
   * The one way a detail edit leaves this screen. Both Save controls arrive
   * here: the form's own submit button, and the resolve bar's, which is
   * associated with the form by `form="task-fields"` even though it is drawn
   * outside it. A control that called `saveFields` directly would be a second
   * path with none of the form's checks on it, and Title is `required` — the
   * previous direct call sent `title: ''` for a cleared title, which the core's
   * text check accepts and the board then draws as a task with a blank link.
   *
   * `reportValidity` is the reporting half, not a duplicate of the browser's
   * own: it says which field is wrong instead of failing silently, and it makes
   * the single path hold in any environment rather than only where interactive
   * validation runs.
   */
  const submitFields = (): void => {
    if (fields.current?.reportValidity() === false) return;
    saveFields();
  };

  const onFields = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    submitFields();
  };

  return { busy, because, conflict, fields, lifecycle, onFields };
}

/** The names this reader may list, by person. */
function namesOf(people: { readonly state: ReadState<PersonListResult> }): Map<string, string> {
  const { state } = people;
  const persons = state.outcome === 'ready' ? state.value.persons : [];
  return new Map(persons.map((person) => [person.personId, person.name]));
}

/** Every keystroke lands in both places: the form, and the draft above it. */
function editorOf(
  onDraft: LoadedProps['onDraft'],
  base: DraftBase,
  now: { readonly title: string; readonly due: string },
): (next: { title?: string; due?: string }) => void {
  return (next) => {
    const nextTitle = next.title ?? now.title;
    const nextDue = next.due ?? now.due;
    // Typed back to where it started is not an unsaved edit. Holding a draft
    // there would lock the other controls for no reason a person could see.
    onDraft(
      nextTitle === base.title && nextDue === base.due ? null : { title: nextTitle, due: nextDue },
      base,
    );
  };
}

function Loaded(props: LoadedProps): ReactElement {
  const { client, task } = props;
  const execution = useTaskExecution({
    client,
    grantKey: props.grantKey,
    taskKey: task.key,
    taskId: task.id,
    readOf: props.taskRead,
  });
  const saved = { title: task.title ?? '', due: task.due === null ? '' : task.due.slice(0, 10) };
  // The form shows the draft, else the task as last read: with no draft, a
  // live re-read that keeps this mounted still shows the newest value.
  const title = props.draft?.title ?? saved.title;
  const due = props.draft?.due ?? saved.due;
  // T3e2: the outage reports are the team's, from the queue. A provider drop
  // invalidates the task, and its live re-read keeps this page mounted, so
  // each task read asks the queue again.
  const outages = useRead<QueueResult>({
    grantKey: props.grantKey,
    run: () => client.read<QueueResult>('task.queue', {}),
    isEmpty: (value) => (value.outages ?? []).length === 0,
    deps: [],
  });
  useRereadOn(task, outages.refresh);

  // Where this edit began. An existing draft keeps its own starting point; a
  // first keystroke takes the record as it stands right now.
  const base: DraftBase = props.draft?.base ?? {
    revision: task.revision,
    title: saved.title,
    due: saved.due,
    task,
  };
  const dirty = props.draft !== null;

  // C2: who else is here, for this task and for the app strip.
  const presence = usePresence(client, `task:${task.id}`);
  useShowOnPage(presence.seen);

  const edit = editorOf(props.onDraft, base, { title, due });

  const writes = useTaskWrites(props, { title, due, base });
  const { busy, because, conflict } = writes;

  const people = useRead<PersonListResult>({
    grantKey: props.grantKey,
    run: () => client.read<PersonListResult>('person.list', {}),
    isEmpty: (value) => value.persons.length === 0,
    deps: [],
  });

  // The subtasks the read carries (MP-4-4); no staged output until the
  // agent's output lands, when it follows the same rule.
  const counts = perspectiveCounts({
    steps: stepMarks(task.steps),
    proposals: task.proposals ?? [],
    stagedOutput: false,
  });

  return (
    <PageWrites>
      <div className="stack" data-task={task.id} data-revision={task.revision}>
        <TaskHeader
          task={task}
          execution={execution}
          restart={{ client, onRestarted: props.onChanged }}
        />
        <TaskFacts task={task} />
        <TaskPresence seen={presence.seen} />
        <DeleteRequest
          client={client}
          task={task}
          disabled={busy || dirty}
          onAnswered={props.onChanged}
        />

        <EditNotices
          because={because}
          moved={props.moved}
          conflict={conflict}
          base={base.revision}
          title={title}
          due={due}
          dirty={dirty}
          busy={busy}
          changed={
            props.draft === null ? null : changedSince(props.draft.base.task, task, namesOf(people))
          }
          onDiscard={props.onDiscard}
        />

        <PanelDoorButton door="open" onOpenPanel={props.onOpenPanel} />
        <TeamControls
          props={props}
          people={people}
          writes={writes}
          form={{ title, due, dirty, onEdit: edit, onField: presence.mark }}
        />

        <Perspectives
          counts={counts}
          selected={props.perspective}
          onSelect={props.onPerspective}
          team={<TeamSide props={props} />}
          agent={
            <AgentSide
              execution={execution}
              props={props}
              persons={people.state.outcome === 'ready' ? people.state.value.persons : []}
              outages={<Outages state={outages.state} taskId={task.id} />}
            />
          }
        />
      </div>
    </PageWrites>
  );
}

/** What the Team side draws from: the page's props, the people, the writes and the form. */
interface TeamSideProps {
  readonly props: LoadedProps;
  readonly people: UseReadResult<PersonListResult>;
  readonly writes: TaskWrites;
  readonly form: {
    readonly title: string;
    readonly due: string;
    readonly dirty: boolean;
    readonly onEdit: (next: { title?: string; due?: string }) => void;
    readonly onField: (field: 'title' | 'due' | null) => void;
  };
}

/**
 * The Team side of the task (MP-4-3): the description, its controls, the
 * subtasks and time, the conversation and the history.
 */
function TeamSide(side: Pick<TeamSideProps, 'props'>): ReactElement {
  const { task } = side.props;
  return (
    <>
      <DescriptionSection description={task.description} />

      <StepTitleHeld value={[side.props.stepTitle ?? '', side.props.onStepTitle]}>
        <TeamSubtasks {...side.props} />
      </StepTitleHeld>

      <TeamComments {...side.props} />

      <History history={task.history} />
    </>
  );
}

/** Task state and marks share the page's current revision and unsaved-edit lock. */
function TaskStateControls({
  props,
  writes,
  form,
}: Pick<TeamSideProps, 'props' | 'writes' | 'form'>): ReactElement {
  const { client, task } = props;
  const locked = writes.busy || form.dirty;
  return (
    <>
      <Lifecycle
        disabled={locked}
        completed={task.completedAt !== null}
        onLifecycle={writes.lifecycle}
      />

      <ScoreFields task={task} scope="page" disabled={locked} onChanged={props.onChanged} />
      <PageStatus
        client={client}
        task={task}
        states={props.states}
        onChanged={props.onChanged}
        disabled={locked}
      />
    </>
  );
}

/** The lifecycle, status, assignee, AI hand-off and details form, held while busy or dirty. */
function TeamControls({ props, people, writes, form }: TeamSideProps): ReactElement {
  const { client, task } = props;
  const locked = writes.busy || form.dirty;
  const toolbar = usePageToolbar();
  const editor = (
    <details
      className="task-controls"
      data-task-controls
      onInvalidCapture={(event) => {
        event.currentTarget.open = true;
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.currentTarget.open = false;
        event.currentTarget.querySelector('summary')?.focus();
        event.stopPropagation();
      }}
    >
      <summary className="dpanel__btn" aria-label="Edit task details" title="Edit task details">
        <Icon name="pencil" size="sm" />
      </summary>
      <div className="task-controls__body">
        <TaskStateControls props={props} writes={writes} form={form} />

        <PageAssignment
          client={client}
          task={task}
          grantKey={props.grantKey}
          people={people}
          disabled={locked}
          onChanged={props.onChanged}
        />

        <DetailsForm
          formRef={writes.fields}
          busy={writes.busy}
          title={form.title}
          due={form.due}
          onEdit={form.onEdit}
          onField={form.onField}
          onSubmit={writes.onFields}
        />

        <DeleteTask client={client} task={task} disabled={locked} onDeleted={props.onChanged} />
      </div>
    </details>
  );
  return toolbar === null ? editor : createPortal(editor, toolbar);
}

/** The team side's conversation, with its draft, open edit and refusal held above the read. */
function TeamComments(props: LoadedProps): ReactElement {
  const { client, task } = props;
  return (
    <Comments
      grantKey={props.grantKey}
      client={client}
      comments={task.comments}
      linked={props.linked}
      recordId={task.id}
      revision={task.revision}
      refusal={props.commentRefusal}
      onRefused={props.onCommentRefused}
      onPosted={props.onChanged}
      onOpenPanel={props.onOpenPanel}
      draft={props.commentDraft}
      onDraft={props.onCommentDraft}
      editing={props.commentEdit}
      onEditing={props.onCommentEdit}
    />
  );
}

/** Above both sides: the write's refusal, a stale press, a conflict and the unsaved edit. */
function EditNotices(props: {
  readonly because: string | null;
  readonly moved: string | null;
  readonly conflict: Parameters<typeof ConflictNotice>[0]['conflict'];
  readonly base: number;
  readonly title: string;
  readonly due: string;
  readonly dirty: boolean;
  readonly busy: boolean;
  readonly changed: Parameters<typeof UnsavedBar>[0]['changed'];
  readonly onDiscard: () => void;
}): ReactElement {
  return (
    <>
      {props.because === null ? null : (
        <p className="field__error" role="alert" data-voice="input-wrong">
          {props.because}
        </p>
      )}

      <MovedNotice because={props.moved} />

      <ConflictNotice
        conflict={props.conflict}
        base={props.base}
        title={props.title}
        due={props.due}
        onDiscard={props.onDiscard}
      />

      <UnsavedBar
        dirty={props.dirty}
        changed={props.changed}
        busy={props.busy}
        onDiscard={props.onDiscard}
      />
    </>
  );
}
