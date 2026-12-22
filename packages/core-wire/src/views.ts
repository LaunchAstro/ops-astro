// SPDX-License-Identifier: AGPL-3.0-only
//
// What the reads answer, as it crosses the wire: the one declaration of each
// read result, for the server and for every client.
//
// This module holds types only and imports types only, so the web and the command line take
// it through the wire package's index with no database code anywhere behind it. A client
// that kept its own copy of these could drift from what the server sends without a typecheck
// noticing, which is how the web came to believe every task has a title.
//
// Each time here is an ISO string, because that is what arrives: the reads
// convert their own `Date`s so the type the server builds is the type a
// client parses.

import type { DeleteRequestView } from './views-delete-request.ts';
import type {
  Action,
  DeliveryState,
  InboxAccess,
  InboxAlert,
  InboxFactKind,
  InboxReason,
  InboxWorkState,
  PresetPlan,
  SettingValueType,
} from '../../core-records/src/index.ts';
import type { AttemptView, TaskLedgerView } from './views-agent.ts';
import type { CommentPin } from './views-review.ts';
import type { CheckView, RunPinView, RunReadView, RunScopeView } from './views-run.ts';
import type { InboxConversation } from './views-chat.ts';
import type { ClientPrivacyView, ClientView, TaskClientFacts } from './views-client.ts';
import type { RankView, TaskScoreFacts } from './views-rank.ts';
import type { TaskMapLink } from './views-map.ts';
import type { TaskStateView, PersonView, TaskRunView, TaskSummary } from './views-task.ts';

export type { RankView, TaskScores } from './views-rank.ts';
export type { TaskStateView, PersonView, TaskRunView, TaskSummary } from './views-task.ts';

export type {
  ClientListResult,
  ClientPrivacyView,
  ClientView,
  TaskClientSummary,
  TaskClientFacts,
} from './views-client.ts';

// A run's pins, reads, checks and scope, and the task's execution and receipt
// reads, live in their own module, re-exported here, so this one stays under
// the 1,000-line cap.
export type {
  RunPinView,
  RunReadView,
  CheckView,
  CoveringGrantView,
  RunScopeView,
  ExecutionRun,
  ExecutionEvent,
  TaskExecutionResult,
  TaskExecution,
  ExecutionGraph,
  ExecutionNode,
  ReceiptResult,
  LiveCorrectionReadResult,
} from './views-run.ts';

// The run ledger, conversation and awaiting-review views live in their own
// module, re-exported here, so this one stays under the 1,000-line cap.
export type {
  TaskLedgerView,
  RunStateView,
  BudgetStopView,
  EnvelopeView,
  ConversationPointerView,
  WrapUpItemView,
  WrapUpView,
  ConversationMessageView,
  ConversationTabView,
  ConversationListResult,
  ConversationReadResult,
  AwaitingReviewView,
  AwaitingReviewResult,
  AttemptView,
} from './views-agent.ts';

export type {
  PrivacyIncidentView,
  BreachRunbookLink,
  HealthSourceName,
  HealthSourceState,
  HealthFault,
  ServiceHealthState,
  HealthSourceView,
  ServiceHealthView,
  ServiceHealthSection,
  OperationsReadResult,
  BreachNoticeDraft,
  BreachNoticesResult,
  SecurityAlertView,
  LastTestedRestoreView,
  UnattendedView,
} from './views-operations.ts';

export interface HistoryEntry {
  /** The audit event's id: what `task.read`'s `historyEventId` looks up. */
  readonly eventId: string;
  readonly at: string;
  /**
   * The keys of the fields the change set, from `HISTORY_FIELDS` and only those
   * this reader may see (U116). Absent when the event did not record its
   * fields (every event written before P20) or named none of them.
   */
  readonly changed?: readonly string[];
  /**
   * The actor, for current staff of this business and for an agent of it, so an
   * agent's change always reads as an agent's; null for anyone else.
   */
  readonly actorId: string | null;
  /** `person`, `agent` or `worker` (MP-4-16); null for an actor this business does not hold. */
  readonly actorKind: string | null;
  /** The person's display name, under the same rule as `personId`. */
  readonly actorName: string | null;
  /**
   * The person the actor is, only for current staff; null for an agent, a
   * worker, a former member or a client's person, and for a reader not shown
   * people (the agent prefix).
   */
  readonly personId: string | null;
  readonly operation: string;
  /**
   * On a `task.duplicate` entry only (MP-4-8): the task it was duplicated
   * from, for a reader who holds read on that task now; null for anyone else.
   */
  readonly duplicatedFrom?: string | null;
}

/**
 * One comment as a reader is shown it.
 *
 * The shape is the same for both audiences and the *contents* are not: an
 * internal reader gets every comment in full, an external one gets the client
 * comments in the fields the catalogue marks `shared`, built by
 * `externalCommentProjection`. The type is `unknown`-valued rather than a
 * fixed record because the external half is catalogue-driven — pinning the
 * keys here would put a second copy of the allowlist in the type, and the
 * whole point of I09 is that classifying a field is the only way to expose it.
 */
export type CommentView = Readonly<Record<string, unknown>>;

export interface TaskDetail extends TaskSummary {
  readonly description: string | null;
  /** The pre-prompt an agent boots on for this task (MP-4-7); null when none is written. */
  readonly agentBrief: string | null;
  /** The in-product address this task is about, path and hash (MP-4-12); null when unlinked. */
  readonly pageLink: string | null;
  /** The time the burn bar measures against, whole minutes (MP-4-8); null when not set. */
  readonly estimateMinutes: number | null;
  /** The work label's id as `task.set_category` stored it (MP-4-8, CS-4.16); null for none. */
  readonly category: string | null;
  readonly history: readonly HistoryEntry[];
  /** Sent only when `historyEventId` was asked: that entry of `history`, or null when it holds none. */
  readonly historyEvent?: HistoryEntry | null;
  /** Oldest first. Empty is a real answer; a denied read never reaches here. */
  readonly comments: readonly CommentView[];
  /**
   * Every proposal on this task, newest lineage first, with its stored version,
   * digest, evidence pack, gate state and expiry, its decision chain and the
   * reservation, lease and attempt an approval produced.
   *
   * It is on the detail rather than behind a read of its own because a task
   * page that showed the evidence and then had to fetch the version separately
   * could offer a decision on a version it never displayed, and the exact
   * version is the whole of what `decide` compares. One read, one answer, one
   * `versionId` for the button to carry. See `reads/proposals.ts` and the
   * "Proposal projection" heading in `docs/local/API.md`.
   */
  readonly proposals: readonly ProposalView[];
  /**
   * The currency of the cap an approval on this task would draw on: the open
   * envelope's cap, or the business's cap before there is one. A proposal in
   * any other currency is refused `CAP_BINDING_MISMATCH` at the decision, so
   * the propose form offers this one and no list of its own. Null when the
   * business has no cap. It is read inside the task read, so a reader who may
   * not read the task is told nothing about the cap.
   */
  readonly capCurrency: string | null;
  /** The task's open envelope, which a top-up raises (T2e); null when none is open. */
  readonly envelope: TaskEnvelope | null;
  /** The task's alerts, newest first (T2h). The detail is the team's, and so are they. */
  readonly alerts: readonly TaskAlert[];
  /**
   * The task's token ledger (MP-6-5): each envelope's allowance, what it was
   * built from, and what is held and spent against it. The per-run rows are the
   * proposals' reservations, each naming its envelope. Read inside the task
   * read, so a reader who may not read the task is told nothing of it. Null
   * for an agent: it names the business's cap, which a delegate on one task is
   * not shown (I09).
   */
  readonly ledger: TaskLedgerView | null;
  /** The derived rank and its calc line (R70, MP-4-9). Worked out at read, never stored. */
  readonly rank: RankView;
  /**
   * The map this ticket belongs to, for the link back to it: sent to a member
   * alone, and null unless their grants reach that map. Never sent to an
   * agent credential, nor in the shared view.
   */
  readonly map?: TaskMapLink | null;
  /** The Ad hoc mark (MP-4-10, CS-4.9): billing reads it, and new time entries default to it. */
  readonly adHoc: boolean;
  /**
   * Client access (MP-4-10, CS-4.10, R45): true exactly when the task is
   * shared with at least one of its client's people. The tick draws this and
   * nothing stored beside it.
   */
  readonly clientAccess: boolean;
  /**
   * The board the task sits on, as its page's crumb reads it (MP-4-1): null
   * when it sits on none. A board is a task, so its title is sent only to a
   * reader who may read that board; anyone else is told there is one.
   */
  readonly board: BoardCrumb | null;
  /** The task's stage as stored (`task.set_stage`), or null when it has none. */
  readonly stage: string | null;
  /**
   * Whether the task is put under a client (`task.set_party`). The facts band
   * says so; the client's name waits on the client model.
   */
  readonly clientSet: boolean;
  /**
   * The task's subtasks (MP-4-4, CS-15.19), in their order: each a full task
   * whose `parent` is this one, and only those the reader may read.
   */
  readonly steps: readonly StepView[];
  /**
   * Time on this task (MP-4-6): the reader's own entries and running timer,
   * and the task's total. Null for an agent, which is sent no one's time.
   */
  readonly time: TaskTimeView | null;
  /** The tags this task carries (MP-4-11), by name. */
  readonly tags: readonly TagView[];
  /**
   * The agent assignee (Assign to AI): the agent holding the task, by name,
   * and its owner, or null. It holds the task until a person changes it.
   * Sent to every person reader; null to an agent.
   */
  readonly agent: AgentAssigneeView | null;
  /**
   * The agents the reader may hand this task to, for the Assign to AI
   * control: their own, or every active agent when they hold `agent:assign`.
   * Empty for an agent.
   */
  readonly myAgents: readonly AgentOfferView[];
  /** The open request to delete it (#2351), or null; sent to a reader inside the business alone. */
  readonly deleteRequest?: DeleteRequestView | null;
}

/** The agent holding a task, and the person who owns it. */
export interface AgentAssigneeView {
  readonly agentId: string;
  readonly name: string;
  /** Null for an agent made before agents had owners and never claimed. */
  readonly owner: PersonView | null;
  /** Whether a run of this agent is in progress on the task, apart from who holds it. */
  readonly live: boolean;
  /** The run a person launched for this agent on the task, while it is open; else null. */
  readonly run: TaskRunView | null;
}

/** One agent the Assign to AI control offers the reader. */
export interface AgentOfferView {
  readonly agentId: string;
  readonly name: string;
}

/** One name in the business's tag vocabulary (MP-4-11). */
export interface TagView {
  readonly id: string;
  readonly name: string;
}

/**
 * A task's time as one person reads it (MP-4-6, RS-VAULT-9: a person sees
 * their own time, never a leaderboard). `entries` are the reader's own, newest
 * first; `totalMinutes` is every person's finished minutes on the task, one
 * number with no names, which the burn bar reads against the estimate.
 */
export interface TaskTimeView {
  readonly entries: readonly TimeEntryView[];
  readonly running: { readonly entryId: string; readonly startedAt: string } | null;
  readonly totalMinutes: number;
  /**
   * The other people timing this task now (Q76, Q77), the reader never among
   * them. A staff reader is sent names alone; an owner or admin of the
   * business is also sent each start. Absent where no one else's time is sent.
   */
  readonly othersWorking?: readonly OtherWorking[];
}

/** Someone else timing a task now: `startedAt` only to an owner or admin (Q77). */
export interface OtherWorking {
  readonly person: PersonView;
  readonly startedAt?: string;
}

/** One of the reader's own time entries. `minutes` is null while it runs. */
export interface TimeEntryView {
  readonly id: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly minutes: number | null;
  readonly note: string;
  readonly adHoc: boolean;
  readonly source: 'timer' | 'log';
}

/**
 * One subtask as its parent's page lists it (MP-4-4). `done` is the completed
 * category; `archived` says when and why a step left the count without being
 * done (MP-4-15), and is null for a live one. `awaitingApproval` is true while
 * a gate on the step's live proposal waits for a decision (MP-5-11's
 * question): the page draws that step with a note and no tick.
 */
export interface StepView {
  readonly id: string;
  readonly key: string;
  readonly title: string | null;
  readonly state: TaskStateView | null;
  readonly done: boolean;
  readonly archived: { readonly at: string; readonly why: string } | null;
  readonly awaitingApproval: boolean;
  readonly assignee: PersonView | null;
  readonly revision: number;
}

/** One alert as `task.read` and `task.queue` carry it (`core-runtime/src/alerts.ts`). */
export interface TaskAlert {
  readonly id: string;
  readonly taskId: string;
  readonly kind: string;
  readonly waitingReason: string | null;
  readonly causeId: string;
  readonly raisedAt: string;
}

/** An open envelope as the task read carries it (T2e). */
export interface TaskEnvelope {
  readonly id: string;
  readonly capId: string;
  readonly currency: string;
  readonly maximumMinor: number;
  readonly heldMinor: number;
  readonly actualMinor: number;
}

/** A task's board as the crumb draws it: its id and title, or that it is withheld. */
export type BoardCrumb =
  | { readonly readable: true; readonly id: string; readonly title: string | null }
  | { readonly readable: false };

/**
 * What a reader outside the business is shown of one task (minimum contract
 * 8.1 R4, 8.2 case 7): its identifier, the task fields the catalogue marks
 * `shared`, the client comments in their shared fields, and the record's
 * revision. Nothing else is on it, so there is no internal field to hide:
 * history, proposals and every unclassified field are absent from the body,
 * not blanked.
 */
export interface SharedTaskView {
  readonly id: string;
  /**
   * The record's version, which `task.comment` requires as
   * `expectedRevision`. An external party with a provisioned `comment` grant
   * may write a client comment (AUTHORITY.md R4), and without this nothing it
   * can read carries the revision the write needs. It is the record's
   * version, not a field value.
   */
  readonly revision: number;
  /**
   * Keyed by field key: every task field the catalogue classifies `shared`,
   * which on the shipped task spine includes `title` and `state` (the state's
   * label, I09). Empty when the catalogue classifies none.
   */
  readonly fields: Readonly<Record<string, unknown>>;
  readonly comments: readonly CommentView[];
}

/**
 * One comment as an internal reader's detail carries it (`commentsFor` in
 * `core-commands/src/reads/tasks.ts`): every field, always, under the comment record's own
 * snake_cased names, and what the read adds. A type alias, so it is also a `CommentView`.
 */
export type InternalCommentView = CommentPin & {
  readonly id: string;
  readonly audience: string;
  readonly author: string;
  /** The author's name, by the history's rule (`isNamed` in reads/actor-names.ts), or null. */
  readonly authorName: string | null;
  readonly body: string;
  readonly comment_type: string;
  readonly posted_at: string;
  readonly edited_at: string | null;
  readonly source: string;
  /** The top-level message this replies to, or null for a message (R42). */
  readonly parent: string | null;
  /**
   * Where a top-level client message stands (DT-19): `owed` (the client's,
   * awaiting the team), `not_acknowledged` (the team's, awaiting the client)
   * or `answered`; null on an internal note and on a reply.
   */
  readonly signal: 'answered' | 'owed' | 'not_acknowledged' | null;
  /**
   * Whether the reader's own actor wrote it, so a screen draws the edit and delete controls on
   * those rows only (CS-4.34). The commands check the author again; this only saves a refusal.
   */
  readonly own: boolean;
};

export interface EvidenceView {
  readonly id: string;
  readonly renderer: string;
  readonly digest: string;
  readonly body: unknown;
}

export interface DecisionLink {
  readonly id: string;
  readonly seq: number;
  readonly decision: string;
  readonly round: number;
  readonly decidedByPersonId: string;
  readonly decidedAt: string;
  readonly signingKeyId: string;
  readonly signature: string;
  readonly prevHash: string;
  readonly hash: string;
  /**
   * Which fields the link covers (`signing.ts`, `LinkVersion`). A `1` is a
   * decision written before the link covered its round, time, lineage, acting
   * actor, evidence digest and key id: it verifies, and those fields on it are
   * not covered by the chain. A `3` is a decision whose signed payload also
   * carries those fields and its place in the chain (`signedFields`).
   */
  readonly linkVersion: number;
  /**
   * The fields of this item the decision's signature covers, in this item's
   * names. The read has already checked each of them against the signed
   * payload. A field shown and not listed is covered only by the unkeyed
   * chain link, which a writer who recomputes every later link can change: on
   * a v1 or v2 decision that is its round, time and place in the chain. The
   * signature and hash are the proof itself and are never listed.
   */
  readonly signedFields: readonly string[];
}

export interface ReservationView {
  readonly id: string;
  /** The task envelope it holds against (MP-6-5): the per-run rows add up to it. */
  readonly envelopeId: string;
  /** The run it holds for: one per-run row of the token panel (MP-6-5). */
  readonly runId: string;
  readonly state: string;
  readonly heldMinor: number;
  readonly actualMinor: number | null;
  /** What settling at the observed cost gave back to the cap (T2d); `null` until settled. */
  readonly releasedMinor: number | null;
  readonly classifiedCause: string | null;
  readonly leaseId: string | null;
  readonly lease: LeaseView | null;
  readonly attempt: AttemptView | null;
}

export interface LeaseView {
  readonly id: string;
  readonly fence: number;
  readonly state: string;
  readonly expiresAt: string;
  readonly holderActorId: string | null;
}

export interface GateView {
  readonly id: string;
  /**
   * The stored state, except that a stored `pending` at or past `expiresAt`
   * reads `expired`. See the head of this file.
   */
  readonly state: string;
  readonly round: number;
  readonly expiresAt: string;
  /**
   * The server's own answer, so a client with a skewed clock cannot disagree.
   * True only for an otherwise pending gate: a decided gate is not expired.
   */
  readonly expired: boolean;
  readonly payloadDigest: string;
}

export interface ProposalVersionView {
  readonly versionId: string;
  readonly version: number;
  readonly purpose: string;
  readonly maximumMinor: number;
  readonly currency: string;
  readonly payloadDigest: string;
  readonly payload: unknown;
  readonly supersededAt: string | null;
  readonly runId: string | null;
  /** The run's first claim, or null before one (MP-6-2's hero time). */
  readonly startedAt: string | null;
  /** A hand-back with no claim after it, or null while the run is out or never ran. */
  readonly endedAt: string | null;
  /** The token units the run's model calls recorded, or null for none (MP-6-2's hero tokens). */
  readonly tokenUnits: number | null;
  /** What the run was given at its start (AW-02's pin slot, 0086); empty with no pin (MP-6-2). */
  readonly pins: readonly RunPinView[];
  /** Each instruction file the run read, in its order (the read ledger, 0086). */
  readonly reads: readonly RunReadView[];
  readonly evidence: EvidenceView | null;
  readonly gate: GateView | null;
  /** The checks the run performed on this version, oldest first (MP-6-1, CS-16.3). */
  readonly checks: readonly CheckView[];
}

export interface ProposalView {
  readonly lineageId: string;
  readonly state: string;
  /** Newest first, so the live version is the head of the list. */
  readonly versions: readonly ProposalVersionView[];
  readonly decisions: readonly DecisionLink[];
  readonly reservations: readonly ReservationView[];
  /** The scope of each lease the lineage's runs took, oldest first (MP-6-4). */
  readonly scopes: readonly RunScopeView[];
}

export interface QueuedWork {
  readonly reservationId: string;
  readonly taskId: string;
  readonly runId: string;
  readonly versionId: string;
  readonly lineageId: string;
  readonly purpose: string;
  readonly heldMinor: number;
  /** The reading agent when it proposed the version, else null. */
  readonly proposedByActorId: string | null;
  /** People then holding the owner role proposed and approved it: the role, never who (ROUTE1905). */
  readonly ownerProposed: boolean;
}

/**
 * One setting, projected.
 *
 * `updatedAt` is an ISO string rather than a `Date` because every other time
 * on this surface is (`TaskSummary.due`, `HistoryEntry.at`): one read handing
 * back a `Date` and the next a string is the difference a client discovers in
 * production.
 */
export interface SettingView {
  readonly key: string;
  readonly value: number | boolean | string | readonly string[] | null;
  /** The scalar or stage-ID array type the row declares. */
  readonly valueType: SettingValueType;
  readonly updatedAt: string;
  /** Null until a command has written it. Nobody owns a shipped default. */
  readonly updatedByActorId: string | null;
  /**
   * What a write names to say which value it is replacing. Starts at 1, and a
   * command that sends a number the row has moved past is refused
   * `VERSION_STALE` rather than having its value merged over the winner's.
   */
  readonly revision: number;
}

/** One thing the caller may do, as the grant model spells it. */
export interface Capability {
  readonly collection: string;
  readonly action: Action;
}

/**
 * The person answer, flattened onto the read result rather than nested.
 *
 * The three fields sit beside `ok` on the wire -- `{ ok: true, personId,
 * businessKey, grants }` -- because that is the shape the surfaces are being
 * written against, and a nested `capabilities` object would have made every
 * client reach through one more level for three fields.
 */
export interface SessionCapabilities {
  /** The signed-in person, or under an agent credential the person it acts for. */
  readonly personId: string;
  /**
   * Under an agent credential (API-2) only: the acting identity, its agent
   * actor, and then `grants` are the ticked keys the person still holds.
   */
  readonly agentActorId?: string;
  /** The business's key, which is what a path and a screen both name it by. */
  readonly businessKey: string;
  /** Distinct pairs, sorted. A pair held at two scopes appears once. */
  readonly grants: readonly Capability[];
}

/**
 * `task.read` for a reader inside the business. The person prefix builds the
 * detail with every comment in full, so its comments are the internal shape;
 * an agent's detail carries the shared projection instead and stays a
 * `TaskDetail`.
 */
export interface InternalTaskDetail extends TaskDetail, TaskClientFacts, TaskScoreFacts {
  readonly comments: readonly InternalCommentView[];
}

/** `task.read` on the person prefix: the whole detail, for a reader inside the business. */
export interface InternalTaskRead {
  readonly ok: true;
  readonly task: InternalTaskDetail;
  /**
   * The business's task states in the workflow's order: the status select's
   * choices, each with the id `task.set_state` takes (Stage 1 adds).
   */
  readonly states: readonly TaskStateView[];
}

/**
 * `task.read` for a reader outside the business. Its own key rather than a
 * second shape under `task`, so a client that reads `task` can never be
 * handed the narrower view and render its missing fields as empty.
 */
export interface SharedTaskRead {
  readonly ok: true;
  readonly sharedTask: SharedTaskView;
}

/** Which of the two arrived is decided by the key, never by the reader's role. */
export type TaskReadResult = InternalTaskRead | SharedTaskRead;

/**
 * One row of a board (MP-5-8): the summary and what the Projects board's
 * cells draw from stored records, each the value `task.read` answers for the
 * same task. The rank is worked out at read in the reader's own pool.
 */
export interface BoardTask extends TaskSummary {
  /** Canonical compact-list filter evidence, derived only for admitted board rows. */
  readonly todo?: Pick<TodoView, 'tags' | 'waitingComments' | 'whoseMove'>;
  readonly rank: RankView;
  /** The stage as `task.set_stage` stored it; null for none. */
  readonly stage: string | null;
  /** True when the task is put under a client (`task.set_party`). */
  readonly clientSet: boolean;
  /**
   * The task's client by id and name (the Clients row door), as `task.read` and
   * `client.list` answer them: null for none, and null beside `clientSet: true`
   * for a client the reader's grants do not reach (CS-4.12).
   */
  readonly client: ClientView | null;
  /**
   * Every finished minute logged on the task (MP-4-6), the total `task.read`'s
   * time answers: one number, no names. Derived at read; 0 for none.
   */
  readonly actualMinutes: number;
  /** The task's estimate in whole minutes (MP-4-8), as `task.read` answers it; null when not set. */
  readonly estimateMinutes: number | null;
  /** The work label's id (CS-4.16), as `task.read` answers it; null for none. */
  readonly category: string | null;
  /** The in-product address the task is about (MP-4-12), as `task.read` answers it; null when unlinked. */
  readonly pageLink: string | null;
  /**
   * Where the task's state stands in the workflow (MP-5-11): the state
   * record's `position`, read with the state, so the board groups in the
   * workflow's order. Null when the task has no state.
   */
  readonly statePosition: number | null;
  /**
   * Why the task waits (MP-5-11), from the run lifecycle: `needs_approval`
   * while a gate on its live version is pending and not expired, whoever may
   * decide it. Null when nothing the board reads holds it.
   */
  readonly waitReason: 'needs_approval' | null;
  /**
   * True when the task waits at an open gate for the caller's decision
   * (MP-5-12): a pending gate, not expired, on its live version, inside the
   * caller's decide grant. The Review mode's rows and its live count.
   */
  readonly awaitingDecision: boolean;
  /** The agent holding the task (Assign to AI), as `task.read` sends it. */
  readonly agent: AgentAssigneeView | null;
  /** The agents the reader may hand the task to, as `task.read` sends them. */
  readonly myAgents: readonly AgentOfferView[];
  /** The reader's own waiting client signals and mentions on the task (MP-5-8); never anyone else's. */
  readonly comments: BoardComments;
}

/**
 * A board row's comment badge (MP-5-8, P-22): of the reader's own open inbox
 * items (INB-1) about the task, how many are `client_comment` and how many
 * `mention`, and when the newest of them was raised; null when there are none.
 */
export interface BoardComments {
  readonly client: number;
  readonly mentions: number;
  readonly latest: string | null;
}

/**
 * One of the reader's own to-dos (MP-7-1, CS-7.23): an open task assigned to
 * the reader, in their business, with its tags and the count of top-level
 * client messages owed by the team (DT-19 `owed`), which filters the list.
 */
export interface TodoView extends TaskSummary {
  readonly tags: readonly TagView[];
  readonly waitingComments: number;
  /** The work label's id (CS-4.16), as `task.read` answers it; null for none. */
  readonly category: string | null;
  /**
   * Whose move it is (DP-14), as the task page derives it: Review while a gate
   * waits on a person, Agent while an agent holds a live lease, Team otherwise.
   */
  readonly whoseMove: 'Review' | 'Agent' | 'Team';
}

/** `task.todos`: the reader's own open tasks, whatever board they sit on. */
export interface TaskTodosResult {
  readonly ok: true;
  readonly todos: readonly TodoView[];
}

export interface TaskBoardResult {
  readonly ok: true;
  /** The board's tasks the caller's grants reach. */
  readonly tasks: readonly BoardTask[];
  /**
   * How many of this board's tasks in the caller's business their grants do
   * not reach: a count, never which (B-22). Only for a member holding
   * task:read on the whole collection; absent for a member reading through
   * record grants, a client login under owner answer 22.
   */
  readonly withheld?: number;
  /** When the newest task served last changed (MP-5-7); null when none is served. */
  readonly changedAt: string | null;
  /** The caller's own person id, which the viewer preset narrows to (MP-5-12). */
  readonly viewer: string;
  /** The caller's owed count, INB-1's one count, as `inbox.count` gives it: Review's count (MP-5-12). */
  readonly owed: number;
  /** The agents the caller may hand a task to, whatever rows are served: the new-task draft's offers (U112); absent on a paged answer. */
  readonly myAgents?: readonly AgentOfferView[];
}

/**
 * One applied write to a task, as the activity ledger lists it (MP-8-4). The
 * actor is named, never identified: the ledger is read by people, and an
 * actor's identifier tells them nothing a name does not.
 */
export interface LedgerEventView {
  readonly id: string;
  readonly at: string;
  /** The person who acted, or what kind of actor it was when no person did. */
  readonly actorName: string;
  /** The command that was applied, by its surface name. */
  readonly operation: string;
  readonly task: { readonly key: string; readonly title: string | null };
}

/** One day in the reader's zone and every event on it, newest first. */
export interface LedgerDayView {
  /** `YYYY-MM-DD` in the zone the reader asked for. */
  readonly day: string;
  readonly events: readonly LedgerEventView[];
}

/**
 * `task.ledger`'s answer: whole days, newest first, never split across pages.
 * `earlier` says whether a day before the last one here has events.
 */
export interface TaskLedgerResult {
  readonly ok: true;
  readonly days: readonly LedgerDayView[];
  readonly earlier: boolean;
  /**
   * Only with `query`: the reader's own matching tasks go past the most the
   * ledger's search reads (C1's bound, 500), so some are not listed.
   */
  readonly more?: boolean;
}

/** A teammate on the Team panel's people strip (MP-7-10): no row is available. */
export interface TeamMemberView {
  readonly personId: string;
  readonly name: string;
  readonly availability: {
    readonly state: 'available' | 'away';
    readonly reason: string | null;
  } | null;
}

export interface TeamListResult {
  readonly ok: true;
  /** The reader's own person, so the panel knows which entry is theirs. */
  readonly you: string;
  readonly people: readonly TeamMemberView[];
}

export interface PersonListResult {
  readonly ok: true;
  readonly persons: readonly PersonView[];
}

/** `agent.mine`: the caller's own agents, by name (Assign to AI). */
export interface AgentMineResult {
  readonly ok: true;
  readonly agents: readonly AgentOfferView[];
}

/** `tag.list`'s answer: the business's tag vocabulary, by name (MP-4-11). */
export interface TagListResult {
  readonly ok: true;
  readonly tags: readonly TagView[];
}

/**
 * `task.queue`'s answer. An empty queue is `[]` beside `ok`, never a refusal.
 * `alerts` are the team's (T2h), and so are `outages` (T3e2); a reader outside
 * the team is sent none.
 */
export interface QueueResult {
  readonly ok: true;
  readonly queue: readonly QueuedWork[];
  readonly alerts: readonly TaskAlert[];
  readonly outages: readonly OutageView[];
}

/** One outage's report, as `task.queue` carries it to the team (T3e2; `core-runtime/src/recovery/outage.ts`). */
export interface OutageView {
  readonly id: string;
  readonly cause: string;
  /** Whose fault the cause names: the provider's, the network's, or ours. */
  readonly fault: string;
  readonly openedAt: string;
  readonly lastDropAt: string;
  /** Null while drops of its cause may still join it. */
  readonly closedAt: string | null;
  /** The file an `audit_copy_missing` report is about (AW-04); null for a drop's. */
  readonly contentDigest: string | null;
  readonly runs: readonly {
    readonly taskId: string;
    readonly runId: string;
    readonly attemptId: string;
    readonly reactivated: boolean;
  }[];
}

/** `preset.plan`'s answer: a dry-run plan that installs and approves nothing. */
export interface PresetPlanResult {
  readonly ok: true;
  readonly plan: PresetPlan;
}

/** One task a search found: enough to list it and to open it. */
export interface SearchHit {
  readonly id: string;
  readonly key: string;
  readonly title: string | null;
}

/** `task.search`'s answer. No match in scope is `[]`, and there is no count. */
export interface TaskSearchResult {
  readonly ok: true;
  readonly hits: readonly SearchHit[];
  /** Only for a server caller that passed a limit: its own matches go past it. */
  readonly more?: boolean;
}

export interface SettingsReadResult {
  readonly ok: true;
  readonly settings: readonly SettingView[];
  /**
   * The AI planning chat's budget (AW-04): the business's planning cap, AUD 50
   * until a person moves it. `set` is false while it is that default.
   */
  readonly planningCap: {
    readonly limitMinor: number;
    readonly currency: string;
    readonly set: boolean;
  };
}

/**
 * The capability answer is flat: `personId`, `businessKey` and `grants` sit
 * beside `ok` rather than under a `capabilities` object, because that is the
 * shape the surfaces read and one nesting level for three fields buys
 * nothing.
 */
export interface CapabilitiesResult extends SessionCapabilities {
  readonly ok: true;
}

/**
 * Who is signed in (C23): the caller's own name, for the person menu, and
 * nothing else about anybody. No identifier: the menu needs none, and an answer
 * that carries only a name cannot carry someone else's.
 */
export interface SessionPersonResult {
  readonly ok: true;
  readonly person: { readonly name: string };
}

/** One permission in effect: an action on a collection, over the scope it reaches. */
export interface AccessPermission {
  readonly collection: string;
  readonly action: Action;
  /** `id` is null exactly at business scope; a client is a `party`. */
  readonly scope: { readonly kind: 'business' | 'party' | 'record'; readonly id: string | null };
}

/** One live grant row naming a person or their acting identity: what `access.revoke` takes. */
export interface AccessGrant extends AccessPermission {
  readonly grantId: string;
}

/**
 * A permission a person may use now, and whether the command path first asks
 * the money step-up (C59) for it: a recent second factor, or for a client a
 * recent sign-in. True exactly when `asksMoneyStepUp` is.
 */
export interface AccessPreview extends AccessPermission {
  readonly stepUp: boolean;
}

/**
 * A person on Team or Clients, with the preview of what they may do now and
 * the live grants behind it, each by id, so one can be revoked.
 */
export interface AccessPerson extends PersonView {
  readonly permissions: readonly AccessPreview[];
  readonly grants: readonly AccessGrant[];
}

/** An agent on a live delegation, under the person record it draws on. */
export interface AccessAgent {
  readonly agentActorId: string;
  readonly delegationId: string;
  readonly purpose: string;
  readonly person: PersonView;
  readonly expiresAt: string;
  /** Its delegation's narrowing of its person's grants, on the one record it is for. */
  readonly permissions: readonly AccessPermission[];
}

/**
 * `access.read`'s answer (C32). The three lists are one set of `people` rows:
 * Team is the assignee list, Clients the people without a membership who
 * stand on a live grant, and each agent names its person rather than copying it.
 */
export interface AccessReadResult {
  readonly ok: true;
  readonly team: readonly AccessPerson[];
  readonly clients: readonly AccessPerson[];
  readonly agents: readonly AccessAgent[];
  /** The business's client records, which a `party` scope names; archived ones marked (#2209). */
  readonly clientRecords: readonly (ClientView & { readonly archived?: true })[];
  /** Each client record's privacy settings (C60), in the same order. */
  readonly clientPrivacy: readonly ClientPrivacyView[];
}

/**
 * One of the caller's own inbox items (INB-1d). The pointers, the task's key
 * and title, and the decider's name are present only while the caller can
 * read the task: a gone entry keeps its own identity and axes and names
 * nothing of the task or the fact it points at (INB-1g reads them at the same
 * read, so the item stays a pointer and never a copy).
 */
export interface InboxEntry {
  readonly id: string;
  readonly reason: InboxReason;
  readonly workState: InboxWorkState;
  readonly access: InboxAccess;
  readonly owed: boolean;
  /** Open, owed and readable now: exactly what the count counts. */
  readonly counted: boolean;
  readonly raisedAt: string;
  readonly closedAt: string | null;
  readonly seenAt: string | null;
  /** The last delivery attempt's state; asked, accepted and delivered are three words. */
  readonly lastDelivery: DeliveryState | null;
  readonly subjectRecordId?: string;
  readonly factKind?: InboxFactKind;
  readonly factId?: string;
  readonly closedByPersonId?: string | null;
  /** The task the item is about, for its link and its name. */
  readonly task?: { readonly key: string; readonly title: string | null };
  /** The team conversation a mention is about (C71), in place of a task. */
  readonly conversation?: InboxConversation;
  /** Who closed it, by name: a cleared decision names who decided. */
  readonly closedBy?: PersonView | null;
  /**
   * The task's client (MP-7-3's group), only where the caller reaches that
   * client as `client.list` does; a caller holding the task alone is not told.
   */
  readonly client?: { readonly clientId: string; readonly name: string };
  /**
   * T2h's alert on the run a readable item points at: the same record the task
   * page and the queue read show (INB-1, the alert's third and last place).
   */
  readonly alert?: InboxAlert;
}

/** `inbox.read`'s answer: the caller's open items and newest page of closed ones, oldest raised first. */
export interface InboxReadResult {
  readonly ok: true;
  readonly inbox: readonly InboxEntry[];
}

/** `inbox.count`'s answer: the list's counted entries, under the same rule. */
export interface InboxCountResult {
  readonly ok: true;
  readonly owed: number;
}
