// SPDX-License-Identifier: AGPL-3.0-only
//
// The wire contract's one way in: the command surface, every command and read
// with its path and prefix, which the API, the web and the command line all
// speak, and the read results they answer with (`views.ts`). It imports
// records for types only and nothing else of the product, so a browser bundle
// can load it without the database.

export {
  COMMAND_SURFACE,
  CSRF_HEADER,
  declarationOf,
  effectAttemptOf,
  effectOperationId,
  EXTERNAL_WRITES,
  admitsSelfWrite,
  DELEGATION_HEADER,
  pathOf,
  ACCOUNT_AVAILABILITY_PATH,
  PREFIX,
  PUBLIC_PREFIX,
  READS,
  SESSION_COOKIE,
  SESSION_PATH,
  SESSION_HEADER,
  type CommandDeclaration,
  type CommandName,
  type Operand,
  type OperandKind,
  type OperandSpec,
} from './surface.ts';
// The key a map's structural writes serialise on, which the envelope asks about.
export { WAYFINDER_MAP_LOCK } from './surface-wayfinder.ts';
// A currency's minor digits, the ISO 4217 table the server and the browser share.
export { minorDigits } from './currency.ts';
// What a task's page link may hold, for the server's check and the web's door.
export { PAGE_LINK_LIMIT, isInProductLink } from './page-link.ts';
export { TASK_STAGES, priorityStageIds, type TaskStage } from './task-stages.ts';
export { TASK_CATEGORIES, type TaskCategory } from './task-categories.ts';
export { HISTORY_FIELDS, HISTORY_OPERATIONS } from './history-words.ts';
// The keys a grant may carry (C32).
export { GRANTABLE_KEYS, isGrantableKey, SELF_SCOPED_COLLECTIONS } from './permission-keys.ts';
export {
  dismissedTipCount,
  isTipRef,
  tipKey,
  tipShown,
  TIPS_HELD_MAX,
  type TipRef,
} from './tips.ts';
// The one refusal shape, for the clients that parse it off the wire. Type-only,
// so no records code reaches a bundle.
export type { CommandRefusal } from '../../core-records/src/index.ts';
// What the reads answer, declared once for the server and every client.
export type {
  AccessAgent,
  AccessGrant,
  AccessPermission,
  AccessPerson,
  AccessPreview,
  AccessReadResult,
  AttemptView,
  AwaitingReviewResult,
  ConversationMessageView,
  ConversationPointerView,
  ConversationListResult,
  ConversationReadResult,
  ConversationTabView,
  WrapUpItemView,
  WrapUpView,
  AwaitingReviewView,
  CheckView,
  RunPinView,
  RunReadView,
  BoardCrumb,
  BreachNoticeDraft,
  BreachNoticesResult,
  BreachRunbookLink,
  HealthFault,
  HealthSourceName,
  HealthSourceState,
  HealthSourceView,
  LastTestedRestoreView,
  OperationsReadResult,
  PrivacyIncidentView,
  SecurityAlertView,
  ServiceHealthSection,
  ServiceHealthState,
  ServiceHealthView,
  Capability,
  CapabilitiesResult,
  SessionPersonResult,
  ClientListResult,
  ClientPrivacyView,
  ClientView,
  TaskClientSummary,
  TaskClientFacts,
  CommentView,
  DecisionLink,
  EvidenceView,
  ExecutionEvent,
  ExecutionGraph,
  ExecutionNode,
  ExecutionRun,
  GateView,
  HistoryEntry,
  InboxCountResult,
  InboxEntry,
  InboxReadResult,
  UnattendedView,
  LiveCorrectionReadResult,
  InternalCommentView,
  InternalTaskDetail,
  InternalTaskRead,
  LeaseView,
  LedgerDayView,
  LedgerEventView,
  PersonListResult,
  TagListResult,
  AgentMineResult,
  TagView,
  AgentAssigneeView,
  TaskRunView,
  AgentOfferView,
  BoardComments,
  TeamListResult,
  TeamMemberView,
  PersonView,
  PresetPlanResult,
  ProposalVersionView,
  ProposalView,
  RunScopeView,
  CoveringGrantView,
  QueuedWork,
  QueueResult,
  RankView,
  TaskScores,
  ReceiptResult,
  ReservationView,
  EnvelopeView,
  BudgetStopView,
  RunStateView,
  TaskLedgerView,
  SearchHit,
  SettingsReadResult,
  SessionCapabilities,
  SettingView,
  SharedTaskRead,
  SharedTaskView,
  TaskAlert,
  OutageView,
  BoardTask,
  StepView,
  TaskBoardResult,
  TaskTodosResult,
  TodoView,
  TaskDetail,
  TaskEnvelope,
  TaskExecution,
  TaskExecutionResult,
  TaskLedgerResult,
  TaskReadResult,
  TaskSearchResult,
  TaskStateView,
  TaskSummary,
  TaskTimeView,
  TimeEntryView,
} from './views.ts';
export type * from './time-mine.ts';
// the team conversation reads' answers (C71-D)
// #1694's correction reads, straight from their module: `views.ts` is at its line cap.
export type {
  CorrectionListItem,
  CorrectionReceiptView,
  LiveCorrectionListResult,
  LiveCorrectionReads,
  LiveCorrectionReceiptsResult,
  ReceiptCapture,
} from './views-run.ts';
export type * from './views-chat.ts';
export type {
  MapComponentView,
  MapView,
  MapViewResult,
  MapFrontierResult,
  MapListResult,
  MapReadResult,
  TaskMapLink,
} from './views-map.ts';
// AW-04's attribution and allowance answers, beside the other agent views.
export type {
  AllowanceResult,
  AttributionResult,
  ConversationModelsResult,
  ConversationModelUnavailableView,
  ConversationModelView,
  ConversationTargetsView,
  PlanningAllowanceView,
  PreReviewAttribution,
  PreReviewRun,
} from './views-agent.ts';
export type {
  InvitationListResult,
  InvitationRole,
  InvitationState,
  InvitationView,
} from './views-invitations.ts';
// Settings ▸ Workflow triggers' registry (C33).
export type {
  ActivationView,
  AutomationDefinitionView,
  AutomationHistoryEntry,
  AutomationHistoryResult,
  AutomationRegistryResult,
  DefinitionVersionView,
  StandingApprovalView,
  ChangeHistoryEntry,
  OccurrenceHistoryEntry,
} from './views-automations.ts';
// Custody's secrets as Settings ▸ Keys reads them (C31), and the connector
// fleet and the per-client graduation region as Connections & signal reads
// them (MP-14-7a, MP-14-10a).
export type {
  ConnectionFleetResult,
  ConnectionGraduationResult,
  ConnectionView,
  GraduationRowView,
  MandateView,
  SecretListResult,
  SecretView,
} from './connection-views.ts';
// Grants, tripwires and the night round on the same page (MP-14-8).
export type {
  ConnectionSignalResult,
  GrantView,
  NightStepView,
  RosterView,
  TripwireView,
} from './signal-views.ts';
// AW-04: a plan version as a planning reply offers it in the chat
export type { PlanOffer, PlanOfferStep } from './plan-offer.ts';
export type { DeleteRequestCommandName } from './surface-bin-names.ts';
export {
  PROPOSAL_DESCRIPTION_LIMIT,
  PROPOSAL_ESTIMATE_LIMIT,
  PROPOSAL_TITLE_LIMIT,
  proposalAssign,
  proposalCreate,
  proposalEdit,
  readProposal,
  type ProposalRead,
  type ProposedPlan,
  type TaskProposal,
} from './task-proposal.ts';
export {
  SITE_PAGE_LIMIT,
  SITE_TEXT_LIMIT,
  sitePagesOf,
  sitePlanRequest,
  type SitePageView,
  type SitePlan,
} from './site-plan.ts';
// the command catalogue and its parity check (API-1)
export * from './catalogue.ts';
// each command's data effects and its class, read by the first-client gate (S0-5)
export * from './data-effects.ts';
// the operations whose value is visual, and the command line's hand-off to them (AW-09)
export { handoffAddress, handoffOf, VISUAL_HANDOFFS, type VisualHandoff } from './handoff.ts';
// What agent runs cost: skill costing and the agents' cost log (MP-14-9, MP-14-6)
export type {
  AgentCostRowView,
  AgentCostsResult,
  AttributionSplitView,
  CostAttachment,
  ModelsView,
  SkillCostsResult,
  SkillCostView,
  SkillFigure,
  SkillUsageView,
  Unavailable,
} from './cost-views.ts';

export {
  isWorkerEndCode,
  outcomeOf,
  RUN_OUTCOMES,
  WORKER_END_CODES,
  type EndCode,
  type RunOutcome,
  type RunOutcomeView,
  type WorkerEndCode,
} from './run-outcomes.ts';
export { AGENT_MODEL_CALL_LIMIT, AGENT_TOOLS, type ToolCall, type TurnPart } from './turns.ts';
// What the review reads answer (C35, #2011).
export type { ReviewCaptureView, ReviewPictureResult, ReviewReadResult } from './views-review.ts';
// What changed at each width (C35, #2105), and the Reviews page's list (#2157).
export type { ReviewListResult, WidthDifference } from './views-review.ts';
export type { DeleteRequestView } from './views-delete-request.ts';
export type { TaskBinResult, TaskBinRow } from './views-bin.ts';
export type { DocsPageResult, DocsTreeResult } from './views-docs.ts';
export type { TimeRunningResult } from './time-running.ts';
