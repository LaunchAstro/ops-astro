// SPDX-License-Identifier: AGPL-3.0-only
//
// The records package's one way in: tenancy, identity, authority, the records engine, the task type
// and the refusal register. It is the bottom layer. It imports neither the runtime nor the command
// package, and every other package reaches it through this file (`.dependency-cruiser.cjs`).
//
// Two names are renamed here because two modules use them for different things: `Refusal` is the
// authority check's, and the identity layer's is `IdentityRefusal`.

export * from './authority/agent-credential-surface.ts';
export { readEnvFile } from './env-file.ts';
export {
  checkDelegatedAuthority,
  delegatingSubjects,
  isLaunchDelegation,
  DELEGATION_STANDS,
  DELEGATION_STANDS_AT_CHECK,
  delegationStandsAt,
  digestOf,
  mintChildDelegation,
  mintPickupChild,
  mintDelegation,
  parentStanding,
  resolveDelegation,
  resolveHistoricalDelegation,
  resolveLiveById,
  resolveNarrowedDelegation,
  resolveSettledByLease,
  revokeDelegation,
  settleDelegation,
  type ChildMintRequest,
  type Delegation,
  type DelegationRefusalCode,
  type MintedDelegation,
  type PurposeScope,
} from './authority/delegations.ts';
export {
  askedFor,
  checkAuthority,
  EFFECTIVE as EFFECTIVE_GRANTS,
  effectiveGrants,
  grantFingerprint,
  grantRowsFingerprint,
  OPERATIONS_MANAGE,
  revokeGrant,
  subjectsOf,
  type Action,
  type Decision,
  type EffectiveGrant,
  type Scope,
  type ScopeKind,
  type ScopeRequest,
  type Subject,
} from './authority/grants.ts';
export { coveredScopes } from './authority/covered-scopes.ts';
export { heldScopes } from './authority/held-scopes.ts';
export { heldPermissions, type HeldPermission } from './authority/held-permissions.ts';
export {
  grantAccess,
  lastManager,
  lockAccess,
  otherManagers,
  type AccessGrant,
} from './authority/access.ts';
export * from './clients/clients.ts';
export * from './clients/client-record.ts';
export * from './clients/client-record-read.ts';
export * from './clients/client-fields.ts';
export {
  checkClientEditRun,
  checkClientModelUse,
  judgeModelRequest,
  listClientPrivacy,
  MODEL_PROVIDERS,
  readClientPrivacy,
  recordModelRequest,
  writeClientPrivacy,
  type ClientPrivacy,
  type ClientUse,
  type ModelRequest,
} from './clients/privacy.ts';
export {
  readableRecordIds,
  readableScope,
  readableTaskCondition,
  readableTaskIds,
  readableTaskParams,
  readsWholeBusiness,
  type ReadableScope,
} from './authority/readable-scope.ts';
export { issueShare, withdrawShares } from './authority/shares.ts';
export * from './identity/index.ts';
export {
  asksMoneyStepUp,
  isMoneyKey,
  judgeStepUp,
  MONEY_STEP_UP_SETTING,
  MONEY_STEP_UP_SWITCH,
  refuseStaleMoneyStep,
  STEP_UP_WINDOW_SECONDS,
} from './authority/step-up.ts';
export {
  INFORMATION_KINDS,
  readPrivacyIncident,
  readPrivacyIncidents,
  recordPrivacyIncident,
  type InformationKind,
  type PrivacyIncident,
  type PrivacyIncidentFacts,
} from './operations/privacy-incidents.ts';
export { readSecurityAlerts, type SecurityAlert } from './operations/security-alerts.ts';
export {
  draftBreachNotices,
  type BreachNotice,
  type BreachNoticeInput,
  type NoticeRecipient,
} from './operations/breach-notices.ts';
export {
  LEGAL_DOCUMENTS,
  ONE_PAGE_WORDS,
  PUBLIC_LEGAL_DOCUMENTS,
  approveLegalVersion,
  draftLegalVersion,
  legalVersionPath,
  publishLegalVersion,
  readPublishedLegal,
  wordsIn,
  type DraftedVersion,
  type LegalDocument,
  type LegalPin,
  type PublishedVersion,
  type VersionRefusal,
} from './operations/legal-documents.ts';
export {
  readDataClasses,
  setDataClass,
  type DataClass,
  type DataClassesState,
  type ListedDataClass,
} from './operations/data-classes.ts';
export {
  readRegister,
  setOverseasService,
  type ListedService,
  type OverseasService,
  type RegisterState,
} from './operations/overseas-services.ts';
export {
  admitsPreference,
  dismissTip,
  isPreferenceKey,
  PREFERENCE_KEYS,
  readPreferences,
  savePreference,
  type PreferenceKey,
} from './preferences/store.ts';
export * from './inbox/index.ts';
export {
  isSettingRevisionStale,
  lockSettingsInstall,
  readBusinessSetting,
  readBusinessSettings,
  writeBusinessSetting,
  type SettingValueType,
} from './records/business-settings.ts';
export { writeRecordData, type DataWrite } from './records/data-write.ts';
export { readFieldDefinitions } from './records/field-store.ts';
export {
  EXTERNAL_SYSTEMS,
  readExternalIds,
  setExternalId,
  xeroContactIdOf,
  type ExternalId,
  type ExternalIdChanged,
  type ExternalSystem,
} from './records/external-ids.ts';
export { isLive, refuseGenericWrite, type FieldDefinition } from './records/fields.ts';
export { planPresetSync, type PresetField, type PresetPlan } from './records/preset-plan.ts';
export { isRecordsRefusal, type RecordsRefusal } from './records/refusals.ts';
export {
  CALLER_VISIBLE,
  isCommandRefusal,
  REFUSAL_REGISTER,
  refuseCommand,
  registeredRefusal,
  statusOf,
  type CommandRefusal,
  type RefusalCode,
  type RuntimeRefusalCode,
} from './register.ts';
export {
  audienceNotPermitted,
  fourEyesRequired,
  gateAlreadyDecided,
  gatePending,
} from './register-gate.ts';
export { UNPRODUCED_CODES } from './register-unproduced.ts';
export * from './tasks/content.ts';
export { raiseAlert, type AlertKind, type Raised, type WaitingReason } from './tasks/alerts.ts';
export * from './team/index.ts';
export {
  DERIVED_ON_CREATE,
  deriveSource,
  lockSiblings,
  mergeFieldValues,
  nextTaskKey,
  planTaskPlacement,
  RANK_GAP,
  rankAfterSiblings,
  siblingRanks,
  wouldCloseParentLoop,
  type EntryPoint,
} from './tasks/placement.ts';
export { assignedPeople, assignedTo, assigneesIfReadable } from './tasks/assignee.ts';
export {
  AGENT_ASSIGN,
  AGENT_NAME_LIMIT,
  AGENT_NAME_SQL,
  agentNameOf,
  createAgent,
  directableAgents,
  directsEveryAgent,
  mayDirectAgent,
  ownAgents,
  personSubjects,
  renameAgent,
  UNNAMED_AGENT,
  type AgentChoice,
} from './authority/agents.ts';
export {
  LAUNCH_HOURS,
  launchPurpose,
  launchRun,
  UNANSWERED_MINUTES,
  type LaunchRequest,
  type LaunchResult,
} from './authority/launches.ts';
export {
  ANSWER_RUN_COMMANDS,
  PICKUP_RUN_COMMANDS,
  excludedFromTakenLaunch,
  TAKEN_FOR,
  takeLaunch,
  type LaunchEndCause,
  type TakeResult,
} from './authority/launch-take.ts';
export { readTaskFamily, type FamilyRow, type TaskFamily } from './tasks/family.ts';
export { changesSince, type ChangesSince, type TaskChange } from './tasks/changes.ts';
export { slotOf, TASK_SPINE, TASK_TYPE_KEY } from './tasks/spine.ts';
export { taskPageRef } from './tasks/page-ref.ts';
export { newTaskState, readTaskStates, setTaskState, type TaskStateRow } from './tasks/state.ts';
export { TASK_STATE_TYPE_KEY, type MachineCategory } from './tasks/states.ts';
export { purgeTrashedRecords, restoreBatch, trashSubtree } from './tasks/trash.ts';
export { conversationsPagedTo } from './tasks/trash.ts';
export {
  isTaskType,
  isWayfinderRecord,
  mapTicketCondition,
  OWNER_TYPES,
  TASK_TYPES,
  wayfinderCondition,
  wayfinderFacts,
  type TaskType,
  type WayfinderFacts,
} from './tasks/wayfinder.ts';
export {
  advisoryLock,
  connect,
  connectAsAdmin,
  connectListener,
  isBusinessId,
  RUNTIME_IDLE_SECONDS,
  type AdminConnection,
  type BusinessId,
  type BusinessTransaction,
  type Database,
  type Isolation,
  type Listener,
  type TenantQuery,
  type TransactionQuery,
} from './tenancy/database.ts';
export { isUuid } from './tenancy/ids.ts';
export * from './onboarding/index.ts';
export { hasRoom, type DurableLimit } from './tenancy/limit.ts';
export { connectOutbox, type ApiEvent, type Outbox } from './tenancy/outbox.ts';
export { loginLiveElsewhere } from './identity/shared-login.ts';
export * from './site/index.ts';
// C35's review records and the storage seam (#2011).
export * from './review/index.ts';
export * from './automations/index.ts';
export * from './custody/surface.ts';
export { factorLoginLiveElsewhere } from './identity/factor-elsewhere.ts';
// The connector fleet and a repair's start (MP-14-7a): no value is read.
export * from './connections/fleet.ts';
// Grants, tripwires and the night round on the same page (MP-14-8).
export * from './connections/signal.ts';
// What agent runs cost, per run from the broker's settled calls (MP-14-9, MP-14-6).
export { listRunCosts, type CostPeriod, type RunCostRow } from './costs/run-costs.ts';
// Graduation and standing mandates (MP-14-10a): the region's rows and core's check.
export * from './mandates/mandates.ts';
export * from './mandates/question.ts';
// The mandate writers (MP-14-10a), each in core's lock order.
export * from './mandates/writes.ts';
export * from './docs/index.ts';
// A client's contacts and the person type (#2644).
export * from './people/index.ts';
export * from './services/index.ts';
// The brand voice questionnaire's v5 definition and rules (#2714).
export * from './voice/index.ts';
