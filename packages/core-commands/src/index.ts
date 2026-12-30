// SPDX-License-Identifier: AGPL-3.0-only
//
// The command package's one way in: the person and agent envelopes, the read
// executor and the refusal shape they answer with. It sits above records and
// the runtime and imports each through its own `index.ts`.
//
// The wire contract (the command surface and the payload digest) is its own
// package, `core-wire`, because the web and the command line need it and must
// not load this entry, which reaches the database.

export { type AgentRequest } from './commands/agent-call.ts';
export { agentAnswer, executeAgentCommand } from './commands/agent-envelope.ts';
export {
  conversationExchange,
  type Asked,
  type ConversationExchange,
  type ConversationReply,
} from './commands/conversation-exchange.ts';
export {
  CREDENTIAL_REACH,
  executeCredentialCommand,
  atUnheldKey,
  type CredentialQuota,
  type QuotaSlot,
} from './commands/credential-envelope.ts';
export { withMediaReadBack } from './commands/media-readback-context.ts';
export {
  withCarrier,
  withMediaStore,
  withReferenceStore,
  withSaveOrder,
  type MediaStoreSource,
} from './commands/context.ts';
export { describeFault } from './commands/describe-fault.ts';
export { ENQUIRY_LIMITS, landEnquiry, type EnquiryOutcome } from './commands/enquiry-land.ts';
export { FORM_KEY, readEnquiry } from './commands/enquiry-shape.ts';
export { executeCommand } from './commands/envelope.ts';
export { runLiveRevert } from './commands/live-correction-revert.ts';
export {
  proposalForBinding,
  proposeCorrection,
  type ProposePorts,
  type ProposeResult,
  type SeamReads,
} from './commands/live-correction-propose.ts';
export { siteRunnerPorts, type SitePortDependencies } from './commands/live-correction-ports.ts';
export { runLivePublish, type PassOptions } from './commands/live-correction-runner.ts';
export type { CorrectionRun, RunnerPorts, RunResult } from './commands/live-correction-run.ts';
export { listStaffProfiles, saveOwnProfile } from './commands/profiles.ts';
export { setOwnAvailability } from './commands/availability.ts';
export {
  callerAudit,
  modelCallExecutor,
  type ModelBroker,
  type ModelCallExecutor,
} from './commands/model-call.ts';
// AW-01 J: the worker's occurrence path, never a command (no API route, no CLI).
export {
  startOccurrenceRun,
  type OccurrenceAuthority,
  type OccurrenceRun,
  type ReadOccurrenceAuthority,
} from './commands/occurrence-run.ts';
// C52-A's dispatch hands the worker's occurrence to AW-01 J's write.
export { occurrenceRunStarter } from './commands/automation-run.ts';
// The API's interval pass that claims due occurrences and dispatches them (#1318).
export {
  latestDue,
  sweepOccurrences,
  type OccurrenceSweepReport,
  type OccurrenceSweepRequest,
} from './commands/occurrence-sweep.ts';
export {
  GATE_ITEMS,
  gateDecision,
  type GateItem,
  type Readiness,
} from './commands/first-client-gate.ts';
export {
  isCommandRefusal,
  refuseCommand,
  refuseNotFound,
  type CommandRefusal,
} from './commands/refusal.ts';
export { type CommandRequest } from './commands/requests.ts';
// T3d1: the pass asks the register whether an unknown step's effect happened.
export { lookupEffect } from './commands/register-store.ts';
export {
  admitReads,
  executeRead,
  viewerOf,
  type Admission,
  type AdmissionAt,
  type Viewer,
} from './reads/execute.ts';
export { boardReach, joinLiveBoard, shownInbox } from './reads/live-join.ts';
export { admitConversations, hearsConversation } from './reads/live-chat.ts';
export {
  liveAdmissions,
  type LiveAdmitted,
  type LiveAsk,
  type TaskAdmission,
} from './reads/live-realtime.ts';
export { isReadName } from './reads/catalogue.ts';
export {
  HEALTH_STALE_SECONDS,
  readServiceHealth,
  type HealthSource,
  type HealthSources,
  type ServiceObservation,
  type SourceAnswer,
} from './reads/service-health.ts';
export { type ReadRequest } from './reads/requests.ts';
export {
  purgeConversation,
  writeWrapUp,
  type PurgeOutcome,
  type PurgeRefusalCode,
  type PurgeRequest,
  type WrapUpOutcome,
  type WrapUpRequest,
} from './commands/conversation-lifecycle.ts';
export {
  sweepConversations,
  sweepPurgeOperationId,
  type SweepReport,
  type SweepRequest,
} from './commands/conversation-sweep.ts';
export {
  createRollupCache,
  readRollup,
  type Rollup,
  type RollupCache,
  type RollupCacheOptions,
} from './reads/rollup.ts';
export {
  enrolSecondFactor,
  removeSecondFactor,
  verifySecondFactor,
  type FactorCaller,
} from './commands/account-factor.ts';
export {
  type EnrolAnswer,
  type FactorProvider,
  type FactorSession,
  type IssuedFactor,
  type ProviderAnswer,
  type ProviderFault,
  type SessionsEnded,
} from './commands/account-factor-provider.ts';
export {
  PASSWORD_BYTES,
  RESET_COMMAND,
  RESET_TOKEN_MINUTES,
  setPasswordByToken,
  type PasswordReset,
  type PasswordResetCode,
  type PasswordResetResult,
  type ResetDependencies,
} from './commands/account-password.ts';
export {
  ACCEPT_OPERATION,
  acceptInvitation,
  LOGIN_CREATE_OPERATION,
  type AcceptCode,
  type AcceptResult,
} from './commands/invitation-accept.ts';
export {
  endOtherSessions,
  listOwnSessions,
  signOutSession,
  type SessionView,
} from './commands/account-sessions.ts';
export {
  ACCESS_ENDING_CLAIM_SECONDS,
  settleAccessEndings,
  type LoginProvider,
  type SettleReport,
} from './commands/access-end.ts';
export { FACTOR_RESET_CLAIM_SECONDS, settleFactorResets } from './commands/factor-reset-settle.ts';
export {
  addressReleaseOwed,
  releaseEndedAddresses,
  type AddressReleaser,
} from './commands/ended-address-release.ts';
export {
  LOGIN_PROVISION_CLAIM_SECONDS,
  settleLoginProvisions,
} from './commands/login-provision-settle.ts';
export {
  heldElsewhere,
  HELD_ELSEWHERE_FIX,
  lockLoginAddress,
  refuseHeldElsewhere,
} from './commands/login-address.ts';

export { sweepFiles, type FileSweep } from './commands/file-sweep.ts';
export { TOLD_STUCK, TOLD_WAITING } from './commands/file-sweep-telling.ts';
export { withReferenceAgentProvider } from './commands/reference-runtime.ts';
