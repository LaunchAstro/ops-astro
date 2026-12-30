// SPDX-License-Identifier: AGPL-3.0-only
//
// The per-command tables, pinned as they stood at 06ab232.
//
// Written before the command facts were folded into the `COMMAND_SURFACE`
// rows (architecture review d8746a2, candidate 1), and green before and after.
// The tables no longer exist as lists: each is read here off the rows, and the
// agent's two lists are also checked against `agent-envelope.ts`, which still
// keeps its own copy until the agent path reads the rows.
// Five tables are pinned by literal: the runtime-shaped identifier, the
// identifiers each untargeted command takes, the commands that need no
// expected revision, and the agent's two allow-lists. The handler map is
// pinned by what `handleCommand` calls for each write and with which operands,
// so a derivation that sent a command to a different handler, or dropped an
// operand on the way, fails here.
//
// The five untargeted commands that `refuseIrrelevantTarget` never checked
// were pinned as `unchecked` at 06ab232. Architecture observation 2 flipped
// them, red first (`stray-identifiers.test.ts`): each now names the
// identifiers its request type declares, and that change was the one
// deliberate edit to this pin. The second is MP-4-9's `task.set_scores`, a new
// write an agent reaches inside its delegation: one row added to each table
// that lists every write or every agent operation, nothing else moved. The
// third is MP-4-10's `task.set_adhoc`, the same shape as the second. The
// fourth is MP-4-10's Client access, `task.share_with_client` and
// `task.revoke_client_share`: two writes an agent never reaches, one row each
// in the tables that list every write. The fifth is MP-4-5's author-only
// `task.edit_comment` and `task.delete_comment`, two writes an agent reaches
// inside its delegation, one row each in the tables that list every write or
// every agent operation, and `task.comment` handing on its `parentId`.
// The sixth is MP-4-4's parent scope behind S0-5's client lock: `task.set_party`
// goes to `setPartyWhileEmpty`, which refuses once the task has content and
// otherwise hands an empty task to `setParty` (parent scope, carry-down).
// The seventh is MP-4-6's five `time.*` writes: untargeted, an agent never
// reaches them, one row each in the tables that list every write or every
// untargeted one.
// The eighth is MP-4-11's tags: `tag.create`, `task.add_tag` and
// `task.remove_tag`, untargeted writes an agent never reaches, and the
// `tag.list` read, one row each in the tables that list every write, every
// untargeted one or every operation with no expected revision.
// The ninth is the status select's `task.set_state`: a targeted write an
// agent never reaches, to `setStateById` with its state id, one row each in
// the tables that list every write.
// The tenth is the category's `task.set_category` (MP-4-8, CS-4.16), the
// same shape as the third: a write an agent reaches inside its delegation, to
// `setCategory`, one row each in the tables that list every write or every
// agent operation.
// The eleventh is MP-4-8's `task.duplicate`: an untargeted write naming the old
// task in `recordId`, an agent never reaches it, to `duplicateTask` with its
// request, one row each in the tables that list every write, every untargeted
// one or every operation with no expected revision.
// The twelfth is AW-01's `model.call`: a new untargeted lease write an agent
// reaches under its delegation, added to each table it belongs in and to the
// handler map. The thirteenth is AW-05's two answers at the budget stop:
// untargeted person writes naming the task and the run on it, which no agent
// reaches.
// The fourteenth is AW-11's hand-over and handback: untargeted writes on
// `run` an agent reaches under its delegation, and a person is refused both
// by name.
// The fifteenth is C33's `activation.change` and `definition.release`:
// untargeted person writes no agent reaches, one row each in the tables that
// list every write, every untargeted one or every operation with no expected
// revision, beside the `automation.registry` read.
// The sixteenth is C52-A's `activation.adopt`, `activation.roll_back`,
// `activation.turn_off` and `approval.revoke`: untargeted person writes no
// agent reaches, one row each in the same three tables and the handler map.
// Launch from the task adds `task.launch`: a targeted person write no agent
// reaches, a row in the request and handler maps.
// The agent runner adds `task.take_launch`: an untargeted write an agent login
// reaches before any pickup, the third, its `launchId` shaped by the runtime;
// one row in each table that lists it, and a person handler that refuses.
// The seventeenth is a person's own agents (Assign to AI): `agent.create` and
// `agent.rename`, untargeted self writes no agent reaches, one row each in the
// same three tables and the handler map, beside the `agent.mine` read.
// The eighteenth is #1623 R1's `run.end`: an untargeted lease write an agent
// reaches under its delegation, its `leaseId` shaped by the runtime, one row
// in each table that lists it, and a person handler that refuses.
// The nineteenth is #2523's `task.trash` handing on its optional
// `onlyRecords` to `trashTask`; nothing else moved.
// The twentieth is #2209's `tag.archive` and `tag.unarchive`: untargeted
// person writes under `tag:manage` that no agent reaches, one row each in the
// tables that list every write, every untargeted one or every operation with
// no expected revision.
// The twenty-first is #2642's `record.update`: an untargeted write naming the
// client record in `recordId`, which compares its own revision, an agent
// reaches inside a delegation minted for that record, to `updateRecord` with
// its request; one row each in the tables that list every write, every
// untargeted one, every agent operation or every operation with no expected
// revision, beside the `record.get` read.
// The twenty-second is #2644's contacts: `record.create` and `record.update`
// of a person name the client in `clientRecordId`, and the three link writes
// (`record.link`, `record.unlink`, `record.set_main_contact`) name the client
// record in `recordId` and the person in `contactRecordId`; each an agent
// reaches inside a delegation minted for that client's record, none compares
// a revision of its own but `record.update`, and the link writes go to their
// own handlers with the request.
// The twenty-third is #2643's `record.set_external_id`: an untargeted write
// naming the client record in `recordId`, under `billing:manage`, which no
// agent reaches, to `setRecordExternalId` with its request; one row each in
// the tables that list every write, every untargeted one or every operation
// with no expected revision.
// The twenty-fourth is #2715's brand voice questionnaire: `questionnaire.answer`, an
// untargeted write naming the client in `clientId`, which no agent reaches, to
// `answerQuestionnaire` with its request; and the `questionnaire.get` read, which an agent
// reaches inside a delegation minted for that client's record. One row each in the tables
// that list every write, every untargeted one, every agent operation or every operation with
// no expected revision. The twenty-fifth is its submit: `questionnaire.submit`, an untargeted,
// audited write naming the client in `clientId`, which no agent reaches, to
// `submitQuestionnaire` with its request. The twenty-sixth is its move to a later release:
// `questionnaire.upgrade`, an untargeted, audited write naming the client in `clientId`, which
// no agent reaches, to `upgradeQuestionnaire` with its request.
// Beside it, `voice_pack.publish` (#2739), an untargeted, audited write naming the client in
// `clientId`, which no agent reaches, to `publishPack` with its request; and the client's own
// review of it (#2740), `voice_review.verdict` and `voice_review.feedback`, the same shape, to
// `reviewSample` and `reviewFeedback`; and what follows it (#4209), `voice_review.request_refinement`
// to `askRefinement`, and `voice_review.finish` and `voice_pack.mark_ready` to `finishPack`; and
// `voice_pack.publish_page` (#4234), naming a Docs page in `pageId`, to `publishPage`;
// and `voice_pack.portrait` (#4210) to `portrayPack`.
// The twenty-seventh is a client's login: three untargeted writes naming the client in
// `clientId` (the invite its contact in `contactRecordId` too), which no agent reaches, each to
// `clientLoginAct` with its request, and the `client_login.get` read. One row each where every
// write, every untargeted one or every operation with no expected revision is listed.
// The twenty-eighth is the copy of the voice app's answers: `questionnaire.import`, an
// untargeted, audited write under `questionnaire:manage` naming the client in `clientId`, which
// no agent reaches, to `importQuestionnaire` with its request.
// The twenty-ninth is a client's own Docs folder: `docs.create_folder` names the client in
// `clientId` beside `parentId`, one identifier added to its row; nothing else moved.
// The thirtieth is the copy of the voice app's References files: `reference.import`, an
// untargeted write under `questionnaire:manage` naming the client in `clientId`, which no agent
// reaches, to `importReferences` with its request.
// The thirty-first is #4055's reading marks: `inbox.mark_read` with its list, to
// `markEntriesRead`, and `task.mark_read` naming the task in `recordId`, to `markTaskRead`, two
// self-scoped, unaudited writes no agent reaches; and `chat.mark_read` hands its optional
// `threadId` on. One row each in the tables that list every write or every untargeted one.
//
// This suite moves the database counter by zero, so it is a unit suite and
// must not be named in `tests/db/named-suites.json`.

import { describe, expect, it, vi } from 'vitest';
import type { TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';
import type { CommandContext } from '../../packages/core-commands/src/commands/context.ts';
import type { CommandRequest } from '../../packages/core-commands/src/commands/requests.ts';
import {
  COMMAND_SURFACE,
  NEEDS_NO_EXPECTED_REVISION,
  type CommandName,
} from '../../packages/core-wire/src/surface.ts';
import {
  AGENT_SURFACE,
  BEFORE_PICKUP,
} from '../../packages/core-commands/src/commands/agent-envelope.ts';
import { handleCommand } from '../../packages/core-commands/src/commands/handlers.ts';

const calls: { readonly handler: string; readonly operands: readonly unknown[] }[] = [];

/** A stand-in that records its name and every argument after `tx` and `context`. */
function recorder(handler: string) {
  return (_tx: unknown, _context: unknown, ...operands: unknown[]) => {
    calls.push({ handler, operands });
    return Promise.resolve({ kind: 'pinned' });
  };
}

vi.mock('../../packages/core-commands/src/commands/conversations.ts', async (original) => ({
  ...(await original<object>()),
  startConversation: recorder('startConversation'),
  messageConversation: recorder('messageConversation'),
}));
vi.mock('../../packages/core-commands/src/commands/conversation-tabs.ts', async (original) => ({
  ...(await original<object>()),
  renameConversation: recorder('renameConversation'),
  setConversationScope: recorder('setConversationScope'),
  setModel: recorder('setModel'),
}));
vi.mock('../../packages/core-commands/src/commands/conversation-archive.ts', async (original) => ({
  ...(await original<object>()),
  archiveConversation: recorder('archiveConversation'),
  unarchiveConversation: recorder('unarchiveConversation'),
}));
vi.mock('../../packages/core-commands/src/commands/session-end.ts', async (original) => ({
  ...(await original<object>()),
  endOwnSession: recorder('endOwnSession'),
}));
vi.mock('../../packages/core-commands/src/commands/preference-save.ts', async (original) => ({
  ...(await original<object>()),
  saveOwnPreference: recorder('saveOwnPreference'),
  dismissOwnTip: recorder('dismissOwnTip'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-write.ts', async (original) => ({
  ...(await original<object>()),
  createTask: recorder('createTask'),
  updateTask: recorder('updateTask'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-state.ts', async (original) => ({
  ...(await original<object>()),
  setState: recorder('setState'),
  setStateById: recorder('setStateById'),
  writeOwnedFields: recorder('writeOwnedFields'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-scores.ts', async (original) => ({
  ...(await original<object>()),
  setScores: recorder('setScores'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-adhoc.ts', async (original) => ({
  ...(await original<object>()),
  setAdHoc: recorder('setAdHoc'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-category.ts', async (original) => ({
  ...(await original<object>()),
  setCategory: recorder('setCategory'),
}));
vi.mock('../../packages/core-commands/src/commands/task-client-lock.ts', async (original) => ({
  ...(await original<object>()),
  setPartyWhileEmpty: recorder('setPartyWhileEmpty'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-duplicate.ts', async (original) => ({
  ...(await original<object>()),
  duplicateTask: recorder('duplicateTask'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-client-access.ts', async (original) => ({
  ...(await original<object>()),
  shareWithClient: recorder('shareWithClient'),
  revokeClientShare: recorder('revokeClientShare'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-place.ts', async (original) => ({
  ...(await original<object>()),
  moveTask: recorder('moveTask'),
  rankTask: recorder('rankTask'),
  reparentTask: recorder('reparentTask'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-launch.ts', async (original) => ({
  ...(await original<object>()),
  launchTask: recorder('launchTask'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-take-launch.ts', async (original) => ({
  ...(await original<object>()),
  takeLaunchAsPerson: recorder('takeLaunchAsPerson'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-trash.ts', async (original) => ({
  ...(await original<object>()),
  purgeTasks: recorder('purgeTasks'),
  restoreTasks: recorder('restoreTasks'),
  trashTask: recorder('trashTask'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-delete.ts', async (original) => ({
  ...(await original<object>()),
  deleteTask: recorder('deleteTask'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-delete-request.ts', async (original) => ({
  ...(await original<object>()),
  answerDeleteRequest: recorder('answerDeleteRequest'),
  requestDelete: recorder('requestDelete'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-comment.ts', async (original) => ({
  ...(await original<object>()),
  commentOnTask: recorder('commentOnTask'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-comment-edit.ts', async (original) => ({
  ...(await original<object>()),
  changeFrom: () => 'change',
  editTaskComment: recorder('editTaskComment'),
  deleteTaskComment: recorder('deleteTaskComment'),
}));
vi.mock('../../packages/core-commands/src/commands/settings-write.ts', async (original) => ({
  ...(await original<object>()),
  setBusinessSetting: recorder('setBusinessSetting'),
}));
vi.mock('../../packages/core-commands/src/commands/settings-notification.ts', async (original) => ({
  ...(await original<object>()),
  setNotificationChannel: recorder('setNotificationChannel'),
}));
// C80's approver setting reads its writer's key again after the write (a database read).
vi.mock(
  '../../packages/core-commands/src/commands/live-correction-standing.ts',
  async (original) => ({
    ...(await original()),
    writerStillHolds: () => Promise.resolve('stands'),
  }),
);
vi.mock('../../packages/core-commands/src/commands/privacy-write.ts', async (original) => ({
  ...(await original<object>()),
  recordIncident: recorder('recordIncident'),
}));
vi.mock('../../packages/core-commands/src/commands/overseas-write.ts', async (original) => ({
  ...(await original<object>()),
  setService: recorder('setService'),
}));
vi.mock('../../packages/core-commands/src/commands/data-class-write.ts', async (original) => ({
  ...(await original<object>()),
  setClass: recorder('setClass'),
}));
vi.mock('../../packages/core-commands/src/commands/credential-write.ts', async (original) => ({
  ...(await original<object>()),
  issueCredential: recorder('issueCredential'),
  revokeCredential: recorder('revokeCredential'),
}));
vi.mock('../../packages/core-commands/src/commands/gate-write.ts', async (original) => ({
  ...(await original<object>()),
  recordGateItem: recorder('recordGateItem'),
  changeInstallationMode: recorder('changeInstallationMode'),
}));
vi.mock('../../packages/core-commands/src/commands/pool-review-write.ts', async (original) => ({
  ...(await original<object>()),
  recordCapturePoolReview: recorder('recordCapturePoolReview'),
}));
vi.mock('../../packages/core-commands/src/commands/legal-write.ts', async (original) => ({
  ...(await original<object>()),
  draftVersion: recorder('draftVersion'),
  approveVersion: recorder('approveVersion'),
  publishVersion: recorder('publishVersion'),
}));
vi.mock('../../packages/core-commands/src/commands/custody-secrets.ts', async (original) => ({
  ...(await original<object>()),
  setCustodySecret: recorder('setCustodySecret'),
  clearCustodySecret: recorder('clearCustodySecret'),
}));
vi.mock('../../packages/core-commands/src/commands/connector-repair.ts', async (original) => ({
  ...(await original<object>()),
  startConnectorRepair: recorder('startConnectorRepair'),
}));
vi.mock('../../packages/core-commands/src/commands/mandates.ts', async (original) => ({
  ...(await original<object>()),
  fileMandate: recorder('fileMandate'),
  revokeStandingMandate: recorder('revokeStandingMandate'),
  promoteClass: recorder('promoteClass'),
  demoteClass: recorder('demoteClass'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-propose.ts', async (original) => ({
  ...(await original<object>()),
  proposeOnTask: recorder('proposeOnTask'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-decide.ts', async (original) => ({
  ...(await original<object>()),
  decideOnGate: recorder('decideOnGate'),
}));
vi.mock('../../packages/core-commands/src/commands/plan-accept.ts', async (original) => ({
  ...(await original<object>()),
  acceptPlanOnGate: recorder('acceptPlanOnGate'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-pickup.ts', async (original) => ({
  ...(await original<object>()),
  pickupAsPerson: recorder('pickupAsPerson'),
}));
vi.mock('../../packages/core-commands/src/commands/automations.ts', async (original) => ({
  ...(await original<object>()),
  changeActivationAsPerson: recorder('changeActivationAsPerson'),
  releaseDefinitionVersion: recorder('releaseDefinitionVersion'),
}));
vi.mock('../../packages/core-commands/src/commands/automation-approvals.ts', async (original) => ({
  ...(await original<object>()),
  adoptActivationVersion: recorder('adoptActivationVersion'),
  rollBackActivation: recorder('rollBackActivation'),
  turnOffActivationAsPerson: recorder('turnOffActivationAsPerson'),
  revokeStandingApproval: recorder('revokeStandingApproval'),
}));
vi.mock('../../packages/core-commands/src/commands/wayfinder.ts', async (original) => ({
  ...(await original<object>()),
  setTaskType: recorder('setTaskType'),
  scopeMap: recorder('scopeMap'),
}));
vi.mock('../../packages/core-commands/src/commands/wayfinder-revision.ts', async (original) => ({
  ...(await original<object>()),
  reviseMap: recorder('reviseMap'),
}));
vi.mock('../../packages/core-commands/src/commands/wayfinder-chart.ts', async (original) => ({
  ...(await original<object>()),
  chartMap: recorder('chartMap'),
}));
vi.mock('../../packages/core-commands/src/commands/wayfinder-blocking.ts', async (original) => ({
  ...(await original<object>()),
  setBlocking: recorder('setBlocking'),
  claimTicket: recorder('claimTicket'),
  graduateFog: recorder('graduateFog'),
}));
vi.mock('../../packages/core-commands/src/commands/wayfinder-resolve.ts', async (original) => ({
  ...(await original<object>()),
  resolveTicket: recorder('resolveTicket'),
  closeOutOfScope: recorder('closeOutOfScope'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-handback.ts', async (original) => ({
  ...(await original<object>()),
  handbackOwnLease: recorder('handbackOwnLease'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-lease.ts', async (original) => ({
  ...(await original<object>()),
  heartbeatOwnLease: recorder('heartbeatOwnLease'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-dispatch.ts', async (original) => ({
  ...(await original<object>()),
  dispatchOwnLease: recorder('dispatchOwnLease'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-observe.ts', async (original) => ({
  ...(await original<object>()),
  observeOwnLease: recorder('observeOwnLease'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-check.ts', async (original) => ({
  ...(await original<object>()),
  checkOwnLease: recorder('checkOwnLease'),
}));
vi.mock('../../packages/core-commands/src/commands/authority-controls.ts', async (original) => ({
  ...(await original<object>()),
  revokeDelegationAsManager: recorder('revokeDelegationAsManager'),
  revokeGrantAsManager: recorder('revokeGrantAsManager'),
  revokeGrantOnAccess: recorder('revokeGrantOnAccess'),
}));
vi.mock('../../packages/core-commands/src/commands/access-write.ts', async (original) => ({
  ...(await original<object>()),
  createClientRecord: recorder('createClientRecord'),
  grantOnAccess: recorder('grantOnAccess'),
  grantPresetOnAccess: recorder('grantPresetOnAccess'),
}));
vi.mock('../../packages/core-commands/src/commands/client-tag-handlers.ts', async (original) => ({
  ...(await original<object>()),
  manageClientTag: recorder('manageClientTag'),
}));
vi.mock('../../packages/core-commands/src/commands/record-create.ts', async (original) => ({
  ...(await original<object>()),
  createRecord: recorder('createRecord'),
}));
vi.mock('../../packages/core-commands/src/commands/onboarding-restart.ts', () => ({
  restartOnboarding: recorder('restartOnboarding'),
}));
vi.mock('../../packages/core-commands/src/commands/onboarding.ts', async (original) => ({
  ...(await original<object>()),
  startOnboarding: recorder('startOnboarding'),
  recordStepResult: recorder('recordStepResult'),
}));
vi.mock(
  '../../packages/core-commands/src/commands/client-ai-permission-write.ts',
  async (original) => ({
    ...(await original<object>()),
    setClientAiPermission: recorder('setClientAiPermission'),
  }),
);
vi.mock('../../packages/core-commands/src/commands/client-privacy-write.ts', async (original) => ({
  ...(await original<object>()),
  setClientPrivacy: recorder('setClientPrivacy'),
}));
vi.mock('../../packages/core-commands/src/commands/site-bind-write.ts', async (original) => ({
  ...(await original<object>()),
  bindClientSite: recorder('bindClientSite'),
}));
vi.mock('../../packages/core-commands/src/commands/client-import.ts', async (original) => ({
  ...(await original<object>()),
  importClient: recorder('importClient'),
}));
vi.mock('../../packages/core-commands/src/commands/client-archive.ts', async (original) => ({
  ...(await original<object>()),
  setClientArchived: recorder('setClientArchived'),
}));
vi.mock('../../packages/core-commands/src/commands/record-update.ts', async (original) => ({
  ...(await original<object>()),
  updateRecord: recorder('updateRecord'),
}));
vi.mock('../../packages/core-commands/src/commands/contact-handlers.ts', async (original) => ({
  ...(await original<object>()),
  recordSetMainContact: recorder('recordSetMainContact'),
}));
vi.mock('../../packages/core-commands/src/commands/service-handlers.ts', async (original) => ({
  ...(await original<object>()),
  recordLink: recorder('recordLink'),
  recordUnlink: recorder('recordUnlink'),
}));
vi.mock('../../packages/core-commands/src/commands/record-external-id.ts', async (original) => ({
  ...(await original<object>()),
  setRecordExternalId: recorder('setRecordExternalId'),
}));
vi.mock('../../packages/core-commands/src/commands/reference-remove.ts', async (original) => ({
  ...(await original<object>()),
  removeClientReference: recorder('removeClientReference'),
}));
vi.mock('../../packages/core-commands/src/commands/reference-import.ts', async (original) => ({
  ...(await original<object>()),
  importReferences: recorder('importReferences'),
}));
vi.mock('../../packages/core-commands/src/commands/reference-upload.ts', async (original) => ({
  ...(await original<object>()),
  startReference: recorder('startReference'),
  referenceParts: recorder('referenceParts'),
  completeReference: recorder('completeReference'),
}));
vi.mock('../../packages/core-commands/src/commands/reference-annotate.ts', async (original) => ({
  ...(await original<object>()),
  annotateClientReference: recorder('annotateClientReference'),
}));
vi.mock('../../packages/core-commands/src/commands/questionnaire-answer.ts', async (original) => ({
  ...(await original<object>()),
  answerQuestionnaire: recorder('answerQuestionnaire'),
}));
vi.mock('../../packages/core-commands/src/commands/questionnaire-submit.ts', async (original) => ({
  ...(await original<object>()),
  submitQuestionnaire: recorder('submitQuestionnaire'),
}));
vi.mock('../../packages/core-commands/src/commands/questionnaire-upgrade.ts', async (original) => ({
  ...(await original<object>()),
  upgradeQuestionnaire: recorder('upgradeQuestionnaire'),
}));
vi.mock('../../packages/core-commands/src/commands/questionnaire-pack.ts', async (original) => ({
  ...(await original<object>()),
  publishPack: recorder('publishPack'),
}));
vi.mock('../../packages/core-commands/src/commands/questionnaire-page.ts', async (original) => ({
  ...(await original<object>()),
  publishPage: recorder('publishPage'),
}));
vi.mock('../../packages/core-commands/src/commands/questionnaire-review.ts', async (original) => ({
  ...(await original<object>()),
  reviewSample: recorder('reviewSample'),
  reviewFeedback: recorder('reviewFeedback'),
  askRefinement: recorder('askRefinement'),
  finishPack: recorder('finishPack'),
  portrayPack: recorder('portrayPack'),
}));
vi.mock('../../packages/core-commands/src/commands/client-login.ts', async (original) => ({
  ...(await original<object>()),
  clientLoginAct: recorder('clientLoginAct'),
}));
vi.mock('../../packages/core-commands/src/commands/questionnaire-import.ts', async (original) => ({
  ...(await original<object>()),
  importQuestionnaire: recorder('importQuestionnaire'),
}));
vi.mock('../../packages/core-commands/src/commands/access-end.ts', async (original) => ({
  ...(await original<object>()),
  endAccessOnSettings: recorder('endAccessOnSettings'),
}));
vi.mock('../../packages/core-commands/src/commands/factor-reset.ts', async (original) => ({
  ...(await original<object>()),
  resetFactorOnSettings: recorder('resetFactorOnSettings'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-time.ts', async (original) => ({
  ...(await original<object>()),
  startTime: recorder('startTime'),
  stopTime: recorder('stopTime'),
  logTimeEntry: recorder('logTimeEntry'),
  setEntryNote: recorder('setEntryNote'),
  deleteEntry: recorder('deleteEntry'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-tags.ts', async (original) => ({
  ...(await original<object>()),
  createTagNamed: recorder('createTagNamed'),
  addTagToTask: recorder('addTagToTask'),
  removeTagFromTask: recorder('removeTagFromTask'),
  archiveTagNamed: recorder('archiveTagNamed'),
  unarchiveTagNamed: recorder('unarchiveTagNamed'),
}));
vi.mock('../../packages/core-commands/src/commands/agents.ts', async (original) => ({
  ...(await original<object>()),
  makeAgent: recorder('makeAgent'),
  renameOwnAgent: recorder('renameOwnAgent'),
}));
vi.mock('../../packages/core-commands/src/commands/live-corrections.ts', async (original) => ({
  ...(await original<object>()),
  decideLiveCorrection: recorder('decideLiveCorrection'),
  requestLiveCorrection: recorder('requestLiveCorrection'),
}));
vi.mock('../../packages/core-commands/src/commands/review-commands.ts', async (original) => ({
  ...(await original<object>()),
  openReview: recorder('openReview'),
  askReviewCapture: recorder('askReviewCapture'),
}));
vi.mock('../../packages/core-commands/src/commands/review-captures.ts', async (original) => ({
  ...(await original<object>()),
  claimCaptureAsPerson: recorder('claimCaptureAsPerson'),
  landCaptureAsPerson: recorder('landCaptureAsPerson'),
}));
vi.mock('../../packages/core-commands/src/commands/review-carry.ts', async (original) => ({
  ...(await original<object>()),
  carryPinsAsPerson: recorder('carryPinsAsPerson'),
}));
vi.mock('../../packages/core-commands/src/commands/docs.ts', async (original) => ({
  ...(await original<object>()),
  fileDocsFolder: recorder('fileDocsFolder'),
  fileDocsPage: recorder('fileDocsPage'),
  reviseDocsPage: recorder('reviseDocsPage'),
}));
vi.mock('../../packages/core-commands/src/commands/docs-folders.ts', async (original) => ({
  ...(await original<object>()),
  renameFolder: recorder('renameFolder'),
  moveFolder: recorder('moveFolder'),
}));
vi.mock('../../packages/core-commands/src/commands/enquiry-forms.ts', async (original) => ({
  ...(await original<object>()),
  makeForm: recorder('makeForm'),
  saveDraft: recorder('saveDraft'),
  publishDraft: recorder('publishDraft'),
  closeForm: recorder('closeForm'),
  reopenForm: recorder('reopenForm'),
}));
vi.mock('../../packages/core-commands/src/commands/review-change.ts', async (original) => ({
  ...(await original<object>()),
  proposeChange: recorder('proposeChange'),
  decideChange: recorder('decideChange'),
}));
vi.mock('../../packages/core-commands/src/commands/review-change-task.ts', async (original) => ({
  ...(await original<object>()),
  makeChangeTaskAsPerson: recorder('makeChangeTaskAsPerson'),
}));
vi.mock('../../packages/core-commands/src/commands/review-pin.ts', async (original) => ({
  ...(await original<object>()),
  pinComment: recorder('pinComment'),
}));
vi.mock('../../packages/core-commands/src/commands/media-commands.ts', async (original) => ({
  ...(await original<object>()),
  startUpload: recorder('startUpload'),
  uploadParts: recorder('uploadParts'),
  completeUpload: recorder('completeUpload'),
  abandonUpload: recorder('abandonUpload'),
}));
vi.mock('../../packages/core-commands/src/commands/review-run-verdict.ts', async (original) => ({
  ...(await original<object>()),
  refusePersonRunReview: recorder('refusePersonRunReview'),
}));
vi.mock('../../packages/core-commands/src/commands/media-store-readback.ts', () => ({
  storeReadBack: recorder('storeReadBack'),
}));
vi.mock('../../packages/core-commands/src/commands/review-decide.ts', async (original) => ({
  ...(await original<object>()),
  decideReview: recorder('decideReview'),
  recordAstraReview: recorder('recordAstraReview'),
}));
vi.mock(
  '../../packages/core-commands/src/commands/live-correction-review.ts',
  async (original) => ({
    ...(await original<object>()),
    recordReview: recorder('recordReview'),
    setSingleOperator: recorder('setSingleOperator'),
  }),
);
vi.mock(
  '../../packages/core-commands/src/commands/live-correction-revert-ask.ts',
  async (original) => ({
    ...(await original<object>()),
    askLiveRevert: recorder('askLiveRevert'),
  }),
);
vi.mock('../../packages/core-commands/src/commands/chat.ts', async (original) => ({
  ...(await original<object>()),
  sendDirect: recorder('sendDirect'),
  markOwnRead: recorder('markOwnRead'),
}));
vi.mock('../../packages/core-commands/src/commands/chat-reactions.ts', async (original) => ({
  ...(await original<object>()),
  reactToMessage: recorder('reactToMessage'),
}));
vi.mock('../../packages/core-commands/src/commands/chat-groups.ts', async (original) => ({
  ...(await original<object>()),
  joinChannel: recorder('joinChannel'),
  startGroupConversation: recorder('startGroupConversation'),
  sendGroupMessage: recorder('sendGroupMessage'),
  renameGroupConversation: recorder('renameGroupConversation'),
  changeGroupConversationMembers: recorder('changeGroupConversationMembers'),
  leaveGroupConversation: recorder('leaveGroupConversation'),
}));
vi.mock('../../packages/core-commands/src/commands/invitations.ts', async (original) => ({
  ...(await original<object>()),
  invitationAct: recorder('invitationAct'),
}));
vi.mock('../../packages/core-commands/src/commands/inbox-seen.ts', async (original) => ({
  ...(await original<object>()),
  stampOwnSeen: recorder('stampOwnSeen'),
}));
vi.mock('../../packages/core-commands/src/commands/read-marks.ts', async (original) => ({
  ...(await original<object>()),
  markEntriesRead: recorder('markEntriesRead'),
  markTaskRead: recorder('markTaskRead'),
}));
vi.mock('../../packages/core-commands/src/commands/tasks-controls.ts', async (original) => ({
  ...(await original<object>()),
  cancelOnTask: recorder('cancelOnTask'),
  restartOnTask: recorder('restartOnTask'),
}));
vi.mock('../../packages/core-commands/src/commands/budget-top-up.ts', async (original) => ({
  ...(await original<object>()),
  topUpOnTask: recorder('topUpOnTask'),
}));
vi.mock('../../packages/core-commands/src/commands/budget-record-outcome.ts', async (original) => ({
  ...(await original<object>()),
  recordOutcomeOnTask: recorder('recordOutcomeOnTask'),
}));
vi.mock('../../packages/core-commands/src/commands/budget-write-off.ts', async (original) => ({
  ...(await original<object>()),
  writeOffOnTask: recorder('writeOffOnTask'),
}));
vi.mock('../../packages/core-commands/src/commands/budget-planning-cap.ts', async (original) => ({
  ...(await original<object>()),
  setPlanningCap: recorder('setPlanningCap'),
}));
vi.mock('../../packages/core-commands/src/commands/model-call-person.ts', async (original) => ({
  ...(await original<object>()),
  refuseModelCallAsPerson: recorder('refuseModelCallAsPerson'),
  refuseRunEndAsPerson: recorder('refuseRunEndAsPerson'),
}));
vi.mock('../../packages/core-commands/src/commands/child-work-person.ts', async (original) => ({
  ...(await original<object>()),
  refuseChildWorkAsPerson: recorder('refuseChildWorkAsPerson'),
}));
vi.mock('../../packages/core-commands/src/commands/run-answers.ts', async (original) => ({
  ...(await original<object>()),
  topUpOnRun: recorder('topUpOnRun'),
  endOnRun: recorder('endOnRun'),
}));
vi.mock('../../packages/core-commands/src/commands/run-state.ts', async (original) => ({
  ...(await original<object>()),
  reviseStateOnRun: recorder('reviseStateOnRun'),
}));

const PINNED_RUNTIME_SHAPED = {
  'task.check': 'leaseId',
  'task.handback': 'leaseId',
  'task.heartbeat': 'leaseId',
  'task.dispatch': 'leaseId',
  'task.observe': 'leaseId',
  'task.pickup': 'reservationId',
  'task.take_launch': 'launchId',
  'model.call': 'leaseId',
  'run.delegate_child': 'leaseId',
  'run.end': 'leaseId',
  'review.capture_claim': 'leaseId',
  'review.capture_land': 'leaseId',
  'review.carry_pins': 'leaseId',
  'review.make_change_task': 'leaseId',
  'review.record_run_review': 'leaseId',
};

const PINNED_UNTARGETED_IDENTIFIERS = {
  'reference.upload_start': ['clientId'],
  'reference.upload_parts': ['referenceId'],
  'reference.upload_complete': ['referenceId'],
  'reference.annotate': ['referenceId'],
  'reference.remove': ['referenceId'],
  'reference.import': ['clientId'],
  'activation.change': ['activationId', 'versionId'],
  'definition.release': ['definitionId'],
  'activation.adopt': ['activationId', 'versionId'],
  'activation.roll_back': ['activationId'],
  'activation.turn_off': ['activationId'],
  'approval.revoke': ['approvalId'],
  'budget.record_outcome': ['recordId', 'attemptId'],
  'budget.set_planning_cap': [],
  'budget.top_up': ['recordId'],
  'budget.write_off': ['recordId', 'attemptId'],
  'access.end': ['holderId'],
  'access.reset_factor': ['holderId'],
  'access.grant': ['holderId', 'clientId'],
  'access.grant_preset': ['holderId'],
  'access.revoke': ['grantId'],
  'client.create': [],
  'client_tag.rename': ['tagRecordId'],
  'client_tag.delete': ['tagRecordId'],
  'client.import': [],
  'record.create': ['clientRecordId'],
  'onboarding.start': ['clientId'],
  'onboarding.step_result': ['recordId'],
  'onboarding.restart': ['recordId'],
  'client.set_ai_permission': ['clientId'],
  'client.set_privacy': ['clientId'],
  'client.bind_site': ['clientId'],
  'client.archive': ['clientId'],
  'client.unarchive': ['clientId'],
  'record.update': ['recordId', 'clientRecordId'],
  'record.link': ['recordId', 'contactRecordId', 'serviceRecordId', 'tagRecordId'],
  'record.unlink': ['recordId', 'contactRecordId', 'serviceRecordId', 'tagRecordId'],
  'record.set_main_contact': ['recordId', 'contactRecordId'],
  'record.set_external_id': ['recordId'],
  'questionnaire.answer': ['clientId'],
  'questionnaire.submit': ['clientId'],
  'questionnaire.upgrade': ['clientId'],
  'voice_pack.publish': ['clientId'],
  'voice_review.verdict': ['clientId'],
  'voice_review.feedback': ['clientId'],
  'voice_review.request_refinement': ['clientId'],
  'voice_review.finish': ['clientId'],
  'voice_pack.mark_ready': ['clientId'],
  'voice_pack.publish_page': ['pageId'],
  'voice_pack.portrait': ['clientId'],
  'client_login.invite': ['clientId', 'contactRecordId'],
  'client_login.resend': ['clientId'],
  'client_login.revoke': ['clientId'],
  'questionnaire.import': ['clientId'],
  'conversation.message': ['conversationId'],
  'conversation.archive': ['conversationId'],
  'conversation.rename': ['conversationId'],
  'conversation.set_model': ['conversationId'],
  'conversation.set_scope': ['conversationId'],
  'conversation.unarchive': ['conversationId'],
  'conversation.start': [],
  'delegation.revoke': [],
  'credential.issue': [],
  'credential.revoke': ['credentialId'],
  'grant.revoke': [],
  'secret.clear': ['secretId'],
  'secret.set': ['clientId'],
  'connector.repair': ['connectionId'],
  'mandate.file': ['clientId'],
  'mandate.revoke': ['mandateId'],
  'graduation.promote': ['classId'],
  'graduation.demote': ['classId'],
  'preference.save': [],
  'preference.dismiss_tip': [],
  'session.end': [],
  'legal.approve_version': ['versionId'],
  'legal.draft_version': [],
  'legal.publish_version': ['versionId'],
  'live_correction.decide': ['correctionId', 'versionId'],
  'live_correction.record_review': ['correctionId'],
  'live_correction.request': ['taskId'],
  'live_correction.revert': ['correctionId'],
  'review.capture': ['revisionId'],
  'review.capture_claim': ['leaseId', 'revisionId'],
  'review.capture_land': ['leaseId', 'revisionId'],
  'review.carry_pins': ['leaseId', 'revisionId'],
  'review.decide': ['reviewId'],
  'review.decide_change': ['changeRequestId'],
  'review.make_change_task': ['leaseId', 'changeRequestId'],
  'review.open': ['taskId'],
  'review.pin_comment': ['revisionId'],
  'review.propose_change': ['commentId'],
  'review.record_astra_review': ['reviewId'],
  'review.record_run_review': ['leaseId', 'revisionId'],
  'map.chart': [],
  'media.store_read_back': [],
  'media.upload_abandon': ['assetId'],
  'media.upload_complete': ['assetId'],
  'media.upload_parts': ['assetId'],
  'media.upload_start': ['taskId'],
  'model.call': ['leaseId'],
  'operations.change_installation_mode': [],
  'operations.record_gate_item': [],
  'operations.record_capture_pool_review': [],
  'privacy.record_incident': [],
  'privacy.set_data_class': [],
  'privacy.set_overseas_service': [],
  'run.child_handback': [],
  'run.delegate_child': ['leaseId'],
  'run.end': ['leaseId'],
  'run.end_at_budget_stop': ['recordId', 'runId'],
  'run.revise_state': ['recordId', 'runId'],
  'run.top_up': ['recordId', 'runId'],
  'inbox.seen': ['itemId'],
  'inbox.mark_read': [],
  'task.mark_read': ['recordId'],
  'invitation.create': [],
  'invitation.resend': ['invitationId'],
  'invitation.revoke': ['invitationId'],
  'notifications.set_channel': [],
  'chat.send_direct': ['teammateId', 'parentId'],
  'chat.mark_read': ['conversationId'],
  'chat.react': ['messageId'],
  'chat.join': ['conversationId'],
  'chat.start_group': [],
  'chat.send_group': ['conversationId', 'parentId'],
  'chat.rename_group': ['conversationId'],
  'chat.change_members': ['conversationId'],
  'chat.leave': ['conversationId'],
  'settings.set_client_sign_off': [],
  'settings.set_four_eyes_threshold': [],
  'settings.set_money_step_up': [],
  'settings.set_priority_stages': [],
  'settings.set_conversation_window': [],
  'settings.set_retention_window': [],
  'settings.set_live_correction_approver': [],
  'settings.set_single_operator': [],
  'task.accept_plan': ['gateId', 'versionId', 'conversationId'],
  'task.cancel': ['recordId', 'lineageId'],
  'task.check': ['leaseId'],
  'task.create': ['parentId', 'board', 'boardSection', 'conversationId'],
  'task.decide': ['gateId', 'versionId'],
  'task.handback': ['leaseId'],
  'task.heartbeat': ['leaseId'],
  'task.dispatch': ['leaseId'],
  'task.duplicate': ['recordId'],
  'task.observe': ['leaseId', 'attemptId'],
  'task.pickup': ['reservationId'],
  'task.purge': [],
  'task.take_launch': ['launchId'],
  'task.restart': ['recordId', 'lineageId'],
  'task.restore': ['batchId'],
  'tag.create': [],
  'tag.archive': ['tagId'],
  'tag.unarchive': ['tagId'],
  'docs.create_folder': ['parentId', 'clientId', 'taskId'],
  'docs.create_page': ['folderId', 'taskId'],
  'docs.update_page': ['pageId', 'folderId', 'taskId'],
  'docs.rename_folder': ['folderId'],
  'docs.move_folder': ['folderId', 'parentId'],
  'form.create': [],
  'form.save_draft': ['formId'],
  'form.publish': ['formId'],
  'form.close': ['formId'],
  'form.reopen': ['formId'],
  'agent.create': [],
  'agent.rename': ['agentId'],
  'task.add_tag': ['recordId', 'tagId'],
  'task.remove_tag': ['recordId', 'tagId'],
  'time.delete': ['entryId'],
  'time.log': ['taskId'],
  'time.set_note': ['entryId'],
  'time.start': ['taskId'],
  'time.stop': ['taskId', 'expectedEntryId'],
};

const PINNED_NEEDS_NO_EXPECTED_REVISION = [
  'access.end',
  'access.grant',
  'access.grant_preset',
  'access.read',
  'access.reset_factor',
  'access.revoke',
  'activation.adopt',
  'activation.change',
  'activation.roll_back',
  'activation.turn_off',
  'agent.create',
  'agent.mine',
  'agent.rename',
  'approval.revoke',
  'automation.history',
  'automation.registry',
  'budget.record_outcome',
  'budget.set_planning_cap',
  'budget.top_up',
  'budget.write_off',
  'chat.change_members',
  'chat.channels',
  'chat.conversations',
  'chat.join',
  'chat.leave',
  'chat.mark_read',
  'chat.messages',
  'chat.react',
  'chat.rename_group',
  'chat.send_direct',
  'chat.send_group',
  'chat.start_group',
  'client.ai_permission',
  'client.archive',
  'client.bind_site',
  'client.board',
  'client.create',
  'client.import',
  'client.list',
  'client.set_ai_permission',
  'client.set_privacy',
  'client.unarchive',
  'client_login.get',
  'client_login.invite',
  'client_login.resend',
  'client_login.revoke',
  'client_tag.delete',
  'client_tag.list',
  'client_tag.rename',
  'connection.fleet',
  'connection.graduation',
  'connection.signal',
  'connector.repair',
  'conversation.allowance',
  'conversation.archive',
  'conversation.list',
  'conversation.message',
  'conversation.models',
  'conversation.read',
  'conversation.rename',
  'conversation.set_model',
  'conversation.set_scope',
  'conversation.start',
  'conversation.unarchive',
  'credential.issue',
  'credential.list',
  'credential.revoke',
  'definition.attribution',
  'definition.release',
  'delegation.revoke',
  'docs.create_folder',
  'docs.create_page',
  'docs.move_folder',
  'docs.page',
  'docs.rename_folder',
  'docs.tree',
  'docs.update_page',
  'enquiry.list',
  'finance.agent_costs',
  'finance.skill_costs',
  'form.close',
  'form.create',
  'form.get',
  'form.list',
  'form.publish',
  'form.reopen',
  'form.save_draft',
  'gate.pending',
  'graduation.demote',
  'graduation.promote',
  'grant.revoke',
  'inbox.count',
  'inbox.mark_read',
  'inbox.read',
  'inbox.seen',
  'inbox.unattended',
  'invitation.create',
  'invitation.list',
  'invitation.resend',
  'invitation.revoke',
  'legal.approve_version',
  'legal.draft_version',
  'legal.publish_version',
  'live_correction.decide',
  'live_correction.list',
  'live_correction.read',
  'live_correction.receipts',
  'live_correction.record_review',
  'live_correction.request',
  'live_correction.revert',
  'mandate.file',
  'mandate.revoke',
  'map.chart',
  'map.frontier',
  'map.list',
  'map.view',
  'media.store_read_back',
  'media.upload_abandon',
  'media.upload_complete',
  'media.upload_parts',
  'media.upload_start',
  'model.call',
  'notifications.set_channel',
  'onboarding.read',
  'onboarding.restart',
  'onboarding.start',
  'onboarding.step_result',
  'operations.change_installation_mode',
  'operations.read',
  'operations.record_capture_pool_review',
  'operations.record_gate_item',
  'person.list',
  'preference.dismiss_tip',
  'preference.read',
  'preference.save',
  'preset.plan',
  'privacy.draft_breach_notices',
  'privacy.record_incident',
  'privacy.set_data_class',
  'privacy.set_overseas_service',
  'questionnaire.answer',
  'questionnaire.get',
  'questionnaire.handoff',
  'questionnaire.import',
  'questionnaire.submit',
  'questionnaire.upgrade',
  'record.create',
  'record.get',
  'record.link',
  'record.set_external_id',
  'record.set_main_contact',
  'record.unlink',
  'record.update',
  'reference.annotate',
  'reference.import',
  'reference.list',
  'reference.remove',
  'reference.sign_read',
  'reference.upload_complete',
  'reference.upload_parts',
  'reference.upload_start',
  'review.capture',
  'review.capture_claim',
  'review.capture_land',
  'review.carry_pins',
  'review.decide',
  'review.decide_change',
  'review.list',
  'review.make_change_task',
  'review.open',
  'review.picture',
  'review.pin_comment',
  'review.propose_change',
  'review.read',
  'review.record_astra_review',
  'review.record_run_review',
  'run.child_handback',
  'run.delegate_child',
  'run.end',
  'run.end_at_budget_stop',
  'run.revise_state',
  'run.top_up',
  'secret.clear',
  'secret.list',
  'secret.set',
  'service.list',
  'session.capabilities',
  'session.end',
  'session.person',
  'session.portal',
  'settings.read',
  'settings.set_client_sign_off',
  'settings.set_conversation_window',
  'settings.set_four_eyes_threshold',
  'settings.set_live_correction_approver',
  'settings.set_money_step_up',
  'settings.set_priority_stages',
  'settings.set_retention_window',
  'settings.set_single_operator',
  'tag.archive',
  'tag.create',
  'tag.list',
  'tag.unarchive',
  'task.accept_plan',
  'task.add_tag',
  'task.bin',
  'task.board',
  'task.cancel',
  'task.check',
  'task.create',
  'task.decide',
  'task.dispatch',
  'task.duplicate',
  'task.execution',
  'task.handback',
  'task.heartbeat',
  'task.ledger',
  'task.mark_read',
  'task.mentionable',
  'task.observe',
  'task.pickup',
  'task.purge',
  'task.queue',
  'task.read',
  'task.receipt',
  'task.remove_tag',
  'task.restart',
  'task.restore',
  'task.search',
  'task.take_launch',
  'task.todos',
  'task.unread',
  'team.list',
  'time.delete',
  'time.log',
  'time.mine',
  'time.running',
  'time.set_note',
  'time.start',
  'time.stop',
  'time.team',
  'trace.read',
  'voice_pack.feedback',
  'voice_pack.get',
  'voice_pack.mark_ready',
  'voice_pack.page',
  'voice_pack.portrait',
  'voice_pack.publish',
  'voice_pack.publish_page',
  'voice_review.feedback',
  'voice_review.finish',
  'voice_review.request_refinement',
  'voice_review.verdict',
];

const PINNED_AGENT_SURFACE = [
  // The three Docs writes and two reads, on the task the agent names in taskId (#2519, #2522).
  'docs.create_folder',
  'docs.create_page',
  'docs.page',
  'docs.tree',
  'docs.update_page',
  'live_correction.request',
  'model.call',
  'onboarding.step_result',
  // A client's brand voice answers, read on the client the agent names in clientId (#2715).
  'questionnaire.get',
  'record.create',
  'record.link',
  'record.set_main_contact',
  'record.unlink',
  'record.update',
  'reference.list',
  'review.capture',
  'review.capture_claim',
  'review.capture_land',
  'review.carry_pins',
  'review.make_change_task',
  'review.open',
  'review.pin_comment',
  'review.propose_change',
  'review.record_run_review',
  'run.child_handback',
  'run.delegate_child',
  'run.end',
  'run.revise_state',
  'session.capabilities',
  // The assignee of its own task under a delegation holding assign (MP-4-8).
  'task.assign',
  'task.check',
  'task.comment',
  'task.create',
  'task.decide',
  'task.delete_comment',
  'task.dispatch',
  'task.edit_comment',
  'task.handback',
  'task.heartbeat',
  'task.observe',
  'task.pickup',
  'task.propose',
  'task.queue',
  'task.read',
  'task.request_delete',
  'task.set_adhoc',
  'task.set_category',
  'task.set_scores',
  'task.take_launch',
  'task.update',
];

const PINNED_BEFORE_PICKUP = ['task.pickup', 'task.queue', 'task.take_launch'];

/** One request per write, each operand a distinct value so a dropped or swapped one shows. */
const REQUESTS: readonly CommandRequest[] = [
  { command: 'reference.remove', operationId: 'op', referenceId: 'ref' },
  {
    command: 'reference.import',
    operationId: 'op',
    phase: 'complete',
    clientId: 'c',
    voiceReferenceIds: ['v'],
    apply: true,
  },
  {
    command: 'reference.upload_start',
    operationId: 'op',
    clientId: 'c',
    originalName: 'reference.pdf',
    type: 'application/pdf',
    byteCount: 12,
    digest: 'sha256:' + '0'.repeat(64),
  },
  { command: 'reference.upload_parts', operationId: 'op', referenceId: 'ref' },
  { command: 'reference.upload_complete', operationId: 'op', referenceId: 'ref' },
  {
    command: 'reference.annotate',
    operationId: 'op',
    referenceId: 'ref',
    field: 'likes',
    value: 'The tone',
  },
  { command: 'task.create', operationId: 'op', fields: { title: 'f-create' } },
  { command: 'task.update', operationId: 'op', recordId: 'r', fields: { title: 'f-update' } },
  { command: 'task.complete', operationId: 'op', recordId: 'r' },
  { command: 'task.reopen', operationId: 'op', recordId: 'r', reason: 'why-reopen' },
  {
    command: 'task.comment',
    operationId: 'op',
    recordId: 'r',
    body: 'b-comment',
    audience: 'a-comment',
    commentType: 't-comment',
    parentId: 'p-comment',
    mentions: 'm-comment',
  },
  {
    command: 'task.edit_comment',
    operationId: 'op',
    recordId: 'r',
    commentId: 'c-edit',
    body: 'b-edit',
    expectedEditedAt: 'e-edit',
    mentions: 'm-edit',
  },
  { command: 'task.delete_comment', operationId: 'op', recordId: 'r', commentId: 'c-delete' },
  {
    command: 'task.propose',
    operationId: 'op',
    recordId: 'r',
    purpose: 'p-propose',
    maximumMinor: 1,
    currency: 'AUD',
    payload: {},
    step: { kind: 'k', payload: {} },
  },
  {
    command: 'task.decide',
    operationId: 'op',
    gateId: 'g',
    versionId: 'v',
    decision: 'approve',
    note: 'n',
  },
  {
    command: 'task.accept_plan',
    operationId: 'op',
    gateId: 'g-accept',
    versionId: 'v-accept',
    note: 'n-accept',
    planText: 't-accept',
    plan: {},
    entryPath: 'e-accept',
    paths: [],
  },
  { command: 'task.pickup', operationId: 'op', reservationId: 'res' },
  { command: 'task.handback', operationId: 'op', leaseId: 'l', fence: 2, outcome: 'done' },
  { command: 'task.start', operationId: 'op', recordId: 'r' },
  { command: 'task.set_state', operationId: 'op', recordId: 'r', stateId: 'state' },
  {
    command: 'task.duplicate',
    operationId: 'op',
    recordId: 'r',
    client: null,
    title: 't-duplicate',
    stepNames: [],
  },
  { command: 'task.assign', operationId: 'op', recordId: 'r', fields: { assignee: 'f-assign' } },
  { command: 'task.triage', operationId: 'op', recordId: 'r', fields: { intake: 'f-triage' } },
  { command: 'task.set_stage', operationId: 'op', recordId: 'r', fields: { stage: 'f-stage' } },
  { command: 'task.set_party', operationId: 'op', recordId: 'r', fields: { party: 'f-party' } },
  {
    command: 'task.set_audience',
    operationId: 'op',
    recordId: 'r',
    fields: { audience: 'f-audience' },
  },
  { command: 'task.set_scores', operationId: 'op', recordId: 'r', fields: { impact: 7 } },
  { command: 'task.set_adhoc', operationId: 'op', recordId: 'r', fields: { ad_hoc: true } },
  { command: 'task.set_category', operationId: 'op', recordId: 'r', fields: { category: 'seo' } },
  { command: 'task.share_with_client', operationId: 'op', recordId: 'r' },
  { command: 'task.revoke_client_share', operationId: 'op', recordId: 'r' },
  { command: 'task.reparent', operationId: 'op', recordId: 'r', parentId: 'parent' },
  { command: 'task.move', operationId: 'op', recordId: 'r', board: 'b', boardSection: 's' },
  { command: 'task.rank', operationId: 'op', recordId: 'r', afterId: 'after' },
  { command: 'task.trash', operationId: 'op', recordId: 'r' },
  { command: 'task.delete', operationId: 'op', recordId: 'r' },
  { command: 'task.request_delete', operationId: 'op', recordId: 'r', reason: 'why' },
  { command: 'task.confirm_delete', operationId: 'op', recordId: 'r', requestId: 'q' },
  { command: 'task.decline_delete', operationId: 'op', recordId: 'r', requestId: 'q' },
  { command: 'task.launch', operationId: 'op', recordId: 'r' },
  { command: 'task.take_launch', operationId: 'op', launchId: 'launch' },
  { command: 'task.restore', operationId: 'op', batchId: 'batch' },
  { command: 'task.purge', operationId: 'op', olderThanDays: 9 },
  {
    command: 'settings.set_four_eyes_threshold',
    operationId: 'op',
    value: 5000,
    expectedRevision: 3,
  },
  { command: 'settings.set_client_sign_off', operationId: 'op', value: true },
  { command: 'settings.set_money_step_up', operationId: 'op', value: false },
  {
    command: 'settings.set_priority_stages',
    operationId: 'op',
    value: ['trust', 'advocacy'],
    expectedRevision: 7,
  },
  { command: 'settings.set_conversation_window', operationId: 'op', value: 14 },
  { command: 'settings.set_retention_window', operationId: 'op', value: 90 },
  {
    command: 'privacy.record_incident',
    operationId: 'op',
    whatHappened: 'w',
    foundAt: 'f',
    foundBy: 'b',
    affected: 'a',
    informationKinds: ['other'],
  },
  { command: 'legal.draft_version', operationId: 'op', document: 'd', version: 'v', body: 'b' },
  { command: 'legal.approve_version', operationId: 'op', versionId: 'version', digest: 'x' },
  { command: 'legal.publish_version', operationId: 'op', versionId: 'version' },
  {
    command: 'privacy.set_overseas_service',
    operationId: 'op',
    service: 's',
    receives: 'r',
    where: 'w',
    trainsOnIt: 't',
    contract: 'c',
    toConfirm: false,
    inUse: true,
  },
  {
    command: 'privacy.set_data_class',
    operationId: 'op',
    dataClass: 'd',
    purpose: 'p',
    disclosures: 'd',
    retention: 'r',
    deletion: 'd',
    inUse: true,
  },
  {
    command: 'credential.issue',
    operationId: 'op',
    scope: [{ collection: 'task', action: 'read' }],
    expiresAt: 'e',
    purpose: 'p',
  },
  { command: 'credential.revoke', operationId: 'op', credentialId: 'credential' },
  { command: 'operations.record_gate_item', operationId: 'op', item: 'i', evidence: 'e' },
  { command: 'operations.change_installation_mode', operationId: 'op', mode: 'm' },
  {
    command: 'operations.record_capture_pool_review',
    operationId: 'op',
    review: 'r',
    poolVersion: 'v',
    evidence: 'e',
    company: 'c',
  },
  { command: 'client.create', operationId: 'op', name: 'n' },
  { command: 'client.import', operationId: 'op', row: { name: 'Example import' }, apply: true },
  { command: 'record.create', operationId: 'op', type: 'client', fields: { name: 'n' } },
  { command: 'onboarding.start', operationId: 'op', clientId: 'c', templateKey: 'standard' },
  { command: 'onboarding.step_result', operationId: 'op', recordId: 'r', outcome: 'done' },
  { command: 'onboarding.restart', operationId: 'op', recordId: 'r' },
  {
    command: 'record.set_external_id',
    operationId: 'op',
    recordId: 'r',
    sourceSystem: 'xero',
    sourceId: null,
  },
  {
    command: 'record.update',
    operationId: 'op',
    recordId: 'r',
    expectedRevision: 1,
    fields: { tier: 't' },
  },
  { command: 'record.link', operationId: 'op', recordId: 'r', contactRecordId: 'p' },
  { command: 'record.unlink', operationId: 'op', recordId: 'r', contactRecordId: 'p' },
  { command: 'record.set_main_contact', operationId: 'op', recordId: 'r', contactRecordId: 'p' },
  {
    command: 'questionnaire.answer',
    operationId: 'op',
    clientId: 'c',
    version: 'v-answer',
    questionCode: 'q-answer',
    value: { main: 'm-answer', followup: '', note: '' },
  },
  { command: 'questionnaire.submit', operationId: 'op', clientId: 'c' },
  { command: 'questionnaire.upgrade', operationId: 'op', clientId: 'c', toVersion: 'v' },
  {
    command: 'voice_pack.publish',
    operationId: 'op',
    clientId: 'c',
    round: 0,
    fingerprint: 'f',
    parts: {},
    samples: [],
  },
  {
    command: 'voice_review.verdict',
    operationId: 'op',
    clientId: 'c',
    packId: 'p',
    sampleId: 's',
    verdict: null,
    note: '',
    expectedRevision: 0,
  },
  {
    command: 'voice_review.feedback',
    operationId: 'op',
    clientId: 'c',
    packId: 'p',
    whatWorks: '',
    whatToChange: '',
    otherNotes: '',
    expectedRevision: 0,
  },
  {
    command: 'voice_review.request_refinement',
    operationId: 'op',
    clientId: 'c',
    packId: 'p',
  },
  { command: 'voice_review.finish', operationId: 'op', clientId: 'c', packId: 'p' },
  { command: 'voice_pack.mark_ready', operationId: 'op', clientId: 'c', packId: 'p' },
  {
    command: 'voice_pack.portrait',
    operationId: 'op',
    clientId: 'c',
    packId: 'p',
    portrait: 't',
  },
  {
    command: 'voice_pack.publish_page',
    operationId: 'op',
    pageId: 'p',
    expectedVersion: 1,
    packId: 'k',
  },
  { command: 'client_login.invite', operationId: 'op', clientId: 'c', contactRecordId: 'p' },
  { command: 'client_login.resend', operationId: 'op', clientId: 'c' },
  { command: 'client_login.revoke', operationId: 'op', clientId: 'c' },
  {
    command: 'questionnaire.import',
    operationId: 'op',
    clientId: 'c',
    spaceCode: 's-import',
    version: 'v-import',
    answers: {},
    submittedAt: null,
    referenceCount: 0,
  },
  {
    command: 'client.set_ai_permission',
    operationId: 'op',
    clientId: 'client',
    enabled: false,
  },
  {
    command: 'client.set_privacy',
    operationId: 'op',
    clientId: 'client',
    modelEgress: false,
    providers: [],
    handlesHealth: false,
    noAgentEdits: false,
  },
  {
    command: 'client.bind_site',
    operationId: 'op',
    clientId: 'client',
    repository: 'owner/name',
    defaultBranch: 'main',
    project: 'project',
    pages: [],
  },
  {
    command: 'client_tag.rename',
    operationId: 'op',
    tagRecordId: 'tag',
    name: 'Renamed',
    expectedRevision: 1,
  },
  { command: 'client_tag.delete', operationId: 'op', tagRecordId: 'tag', expectedRevision: 1 },
  { command: 'client.archive', operationId: 'op', clientId: 'client' },
  { command: 'client.unarchive', operationId: 'op', clientId: 'client' },
  {
    command: 'access.grant',
    operationId: 'op',
    holderId: 'person',
    collection: 'task',
    action: 'read',
    clientId: null,
  },
  { command: 'access.grant_preset', operationId: 'op', holderId: 'person', preset: 'staff' },
  { command: 'access.revoke', operationId: 'op', grantId: 'grant' },
  { command: 'access.end', operationId: 'op', holderId: 'person' },
  { command: 'secret.set', operationId: 'op', name: 'n', value: 'v' },
  { command: 'secret.clear', operationId: 'op', secretId: 's' },
  { command: 'access.reset_factor', operationId: 'op', holderId: 'person' },
  { command: 'connector.repair', operationId: 'op', connectionId: 'c' },
  { command: 'mandate.file', operationId: 'op', clientId: 'c', draftId: 'd' },
  { command: 'mandate.revoke', operationId: 'op', mandateId: 'm' },
  { command: 'graduation.promote', operationId: 'op', classId: 'g' },
  { command: 'graduation.demote', operationId: 'op', classId: 'g' },
  { command: 'grant.revoke', operationId: 'op', grantId: 'grant' },
  { command: 'delegation.revoke', operationId: 'op', delegationId: 'delegation' },
  { command: 'task.cancel', operationId: 'op', recordId: 'r', lineageId: 'lin', reason: 'stop' },
  { command: 'task.restart', operationId: 'op', recordId: 'r', lineageId: 'lin' },
  { command: 'task.heartbeat', operationId: 'op', leaseId: 'l', fence: 4 },
  { command: 'task.dispatch', operationId: 'op', leaseId: 'l', fence: 4 },
  { command: 'task.observe', operationId: 'op', leaseId: 'l', fence: 4, attemptId: 'at' },
  {
    command: 'budget.top_up',
    operationId: 'op',
    recordId: 'r',
    amountMinor: 7,
    fromMaximumMinor: 8,
  },
  {
    command: 'budget.record_outcome',
    operationId: 'op',
    recordId: 'r',
    attemptId: 'at',
    outcome: 'happened',
  },
  {
    command: 'budget.write_off',
    operationId: 'op',
    recordId: 'r',
    attemptId: 'at',
    amountMinor: 0,
    reason: 'why',
  },
  { command: 'task.set_type', operationId: 'op', recordId: 'r', taskType: 'research' },
  { command: 'map.revise', operationId: 'op', recordId: 'r', notes: 'n' },
  { command: 'map.scope', operationId: 'op', recordId: 'r', client: 'c' },
  { command: 'activation.change', operationId: 'op', versionId: 'v', mode: 'manual' },
  { command: 'definition.release', operationId: 'op', name: 'n', modes: ['manual'] },
  { command: 'activation.adopt', operationId: 'op', activationId: 'a', versionId: 'v' },
  { command: 'activation.roll_back', operationId: 'op', activationId: 'a' },
  { command: 'activation.turn_off', operationId: 'op', activationId: 'a' },
  { command: 'approval.revoke', operationId: 'op', approvalId: 'p' },
  { command: 'map.chart', operationId: 'op', title: 't' },
  { command: 'task.set_blocking', operationId: 'op', recordId: 'r', blockedBy: [] },
  { command: 'task.claim', operationId: 'op', recordId: 'r' },
  { command: 'map.graduate', operationId: 'op', recordId: 'r', patchId: 'p', tickets: [] },
  { command: 'task.resolve', operationId: 'op', recordId: 'r', answer: 'a', gist: 'g' },
  { command: 'task.close_out_of_scope', operationId: 'op', recordId: 'r', reason: 'x' },
  {
    command: 'live_correction.request',
    operationId: 'op',
    taskId: 'task',
    page: 'About',
    word: 'w',
    replacement: 'x',
  },
  {
    command: 'live_correction.decide',
    operationId: 'op',
    correctionId: 'c',
    versionId: 'v',
    decision: 'approve',
  },
  { command: 'live_correction.revert', operationId: 'op', correctionId: 'c' },
  {
    command: 'live_correction.record_review',
    operationId: 'op',
    correctionId: 'c',
    versionDigest: 'd',
    verdict: 'approve',
    review: 'r',
  },
  { command: 'settings.set_single_operator', operationId: 'op', value: true },
  { command: 'settings.set_live_correction_approver', operationId: 'op', value: null },
  {
    command: 'review.open',
    operationId: 'op',
    taskId: 't',
    pageUrl: 'u',
    path: 'p',
    sourceRevision: 'r',
  },
  { command: 'review.capture', operationId: 'op', revisionId: 'v' },
  { command: 'review.capture_claim', operationId: 'op', leaseId: 'l', fence: 1, revisionId: 'v' },
  { command: 'review.carry_pins', operationId: 'op', leaseId: 'l', fence: 1, revisionId: 'v' },
  {
    command: 'review.capture_land',
    operationId: 'op',
    leaseId: 'l',
    fence: 1,
    revisionId: 'v',
    width: 390,
    picture: 'AA==',
    observation: {},
  },
  {
    command: 'review.record_run_review',
    operationId: 'op',
    leaseId: 'l',
    fence: 1,
    revisionId: 'v',
    digest: 'd',
    verdict: 'approve',
    review: 't',
  },
  { command: 'review.decide', operationId: 'op', reviewId: 'r', digest: 'd', response: 'approve' },
  {
    command: 'review.record_astra_review',
    operationId: 'op',
    reviewId: 'r',
    digest: 'd',
    verdict: 'approve',
    review: 't',
  },
  {
    command: 'review.pin_comment',
    operationId: 'op',
    revisionId: 'v',
    width: 1480,
    selector: [],
    body: 'b',
    audience: 'internal',
  },
  { command: 'review.propose_change', operationId: 'op', commentId: 'c', text: 't' },
  {
    command: 'media.upload_start',
    operationId: 'op',
    taskId: 't',
    kind: 'video',
    type: 'video/mp4',
    byteCount: 1,
    codec: 'avc1',
    digest: 'd',
  },
  { command: 'media.store_read_back', operationId: 'op', hint: 'oc' },
  { command: 'media.upload_parts', operationId: 'op', assetId: 'a', want: 1 },
  { command: 'media.upload_complete', operationId: 'op', assetId: 'a' },
  { command: 'media.upload_abandon', operationId: 'op', assetId: 'a' },
  { command: 'review.decide_change', operationId: 'op', changeRequestId: 'c', decision: 'approve' },
  {
    command: 'review.make_change_task',
    operationId: 'op',
    leaseId: 'l',
    fence: 1,
    changeRequestId: 'c',
  },
  {
    command: 'budget.set_planning_cap',
    operationId: 'op',
    limitMinor: 2_000,
    currency: 'AUD',
    fromLimitMinor: null,
  },
  {
    command: 'task.check',
    operationId: 'op',
    leaseId: 'l',
    fence: 4,
    name: 'spelling',
    outcome: 'passed',
  },
  { command: 'conversation.start', operationId: 'op', body: 'hello', subject: 's' },
  { command: 'conversation.message', operationId: 'op', conversationId: 'c', body: 'again' },
  { command: 'conversation.rename', operationId: 'op', conversationId: 'c', title: 'Renamed' },
  { command: 'conversation.set_scope', operationId: 'op', conversationId: 'c', page: null },
  { command: 'conversation.set_model', operationId: 'op', conversationId: 'c', model: null },
  { command: 'conversation.archive', operationId: 'op', conversationId: 'c' },
  { command: 'conversation.unarchive', operationId: 'op', conversationId: 'c' },
  { command: 'model.call', operationId: 'op' },
  { command: 'run.end', operationId: 'op' },
  {
    command: 'run.top_up',
    operationId: 'op',
    recordId: 'r',
    runId: 'run',
    askId: 'ask',
    amountMinor: 700,
    currency: 'AUD',
  },
  {
    command: 'run.end_at_budget_stop',
    operationId: 'op',
    recordId: 'r',
    runId: 'run',
    askId: 'ask',
  },
  {
    command: 'run.revise_state',
    operationId: 'op',
    recordId: 'r',
    runId: 'run',
    expectedVersion: 0,
    knowledge: [],
    unknowns: [],
  },
  { command: 'run.delegate_child', operationId: 'op' },
  { command: 'run.child_handback', operationId: 'op' },
  { command: 'time.start', operationId: 'op', taskId: 't-start' },
  { command: 'time.stop', operationId: 'op', taskId: 't-stop', expectedEntryId: 'e-stop' },
  { command: 'time.log', operationId: 'op', taskId: 't-log', duration: '1h', note: 'n-log' },
  { command: 'time.set_note', operationId: 'op', entryId: 'e-note', note: 'n-note' },
  { command: 'time.delete', operationId: 'op', entryId: 'e-delete' },
  { command: 'tag.create', operationId: 'op', name: 'n-tag' },
  { command: 'tag.archive', operationId: 'op', tagId: 'g-archive' },
  { command: 'tag.unarchive', operationId: 'op', tagId: 'g-unarchive' },
  { command: 'docs.create_folder', operationId: 'op', name: 'n-folder' },
  { command: 'docs.create_page', operationId: 'op', folderId: 'f-page', title: 't', body: 'b' },
  { command: 'docs.update_page', operationId: 'op', pageId: 'p-update', expectedVersion: 1 },
  { command: 'docs.rename_folder', operationId: 'op', folderId: 'f-rename', name: 'n-rename' },
  { command: 'docs.move_folder', operationId: 'op', folderId: 'f-move' },
  { command: 'form.create', operationId: 'op', name: 'n-form' },
  { command: 'form.save_draft', operationId: 'op', formId: 'f-save', expectedRevision: 1 },
  { command: 'form.publish', operationId: 'op', formId: 'f-publish', expectedRevision: 1 },
  { command: 'form.close', operationId: 'op', formId: 'f-close' },
  { command: 'form.reopen', operationId: 'op', formId: 'f-reopen' },
  { command: 'agent.create', operationId: 'op', name: 'n-agent' },
  { command: 'agent.rename', operationId: 'op', agentId: 'a-rename', name: 'n-rename' },
  { command: 'task.add_tag', operationId: 'op', recordId: 'r-add', tagId: 'g-add' },
  { command: 'task.remove_tag', operationId: 'op', recordId: 'r-remove', tagId: 'g-remove' },
  { command: 'session.end', operationId: 'op' },
  { command: 'preference.save', operationId: 'op', preference: 'appearance', value: 'dark' },
  {
    command: 'preference.dismiss_tip',
    operationId: 'op',
    page: 'agency:inbox',
    tip: 'triage',
    version: 1,
  },
  { command: 'inbox.seen', operationId: 'op', itemId: 'item' },
  { command: 'inbox.mark_read', operationId: 'op', itemIds: ['item'] },
  {
    command: 'task.mark_read',
    operationId: 'op',
    recordId: 'task',
    upTo: 'then',
    audience: 'internal',
  },
  { command: 'chat.send_direct', operationId: 'op', teammateId: 'mate', body: 'hello' },
  { command: 'chat.mark_read', operationId: 'op', conversationId: 'talk', upTo: 'then' },
  { command: 'chat.react', operationId: 'op', messageId: 'message', emoji: '👍', present: true },
  { command: 'chat.join', operationId: 'op', conversationId: 'channel' },
  {
    command: 'chat.start_group',
    operationId: 'op',
    name: 'crew',
    members: ['m1', 'm2'],
    open: true,
  },
  { command: 'chat.send_group', operationId: 'op', conversationId: 'group', body: 'hi all' },
  {
    command: 'chat.rename_group',
    operationId: 'op',
    conversationId: 'group',
    name: 'crew 2',
    about: 'Plans',
  },
  { command: 'chat.change_members', operationId: 'op', conversationId: 'group', add: ['m3'] },
  { command: 'chat.leave', operationId: 'op', conversationId: 'group' },
  { command: 'notifications.set_channel', operationId: 'op', channel: 'in_app', mode: 'on' },
  { command: 'invitation.create', operationId: 'op', name: 'N', email: 'e', role: 'member' },
  { command: 'invitation.resend', operationId: 'op', invitationId: 'i' },
  { command: 'invitation.revoke', operationId: 'op', invitationId: 'i' },
];

/** Where each request went: `[handler, ...what it was handed after tx and context]`. */
const PINNED_HANDLERS: Readonly<Record<string, readonly unknown[]>> = {
  'reference.remove': ['removeClientReference', 'request'],
  'reference.import': ['importReferences', 'request'],
  'reference.upload_start': ['startReference', 'request'],
  'reference.upload_parts': ['referenceParts', 'request'],
  'reference.upload_complete': ['completeReference', 'request'],
  'reference.annotate': ['annotateClientReference', 'request'],
  'task.create': ['createTask', 'request'],
  'task.update': ['updateTask', 'request'],
  'task.complete': ['setState', 'completed'],
  'task.reopen': ['setState', 'unstarted', 'why-reopen'],
  'task.comment': [
    'commentOnTask',
    'op',
    'b-comment',
    'a-comment',
    't-comment',
    'p-comment',
    'm-comment',
  ],
  'task.edit_comment': ['editTaskComment', 'c-edit', 'b-edit', 'e-edit', 'm-edit'],
  'task.delete_comment': ['deleteTaskComment', 'c-delete'],
  'task.propose': ['proposeOnTask', 'request'],
  'task.decide': ['decideOnGate', 'request'],
  'task.accept_plan': ['acceptPlanOnGate', 'request'],
  'task.pickup': ['pickupAsPerson', 'request'],
  'task.handback': ['handbackOwnLease', 'request'],
  'task.start': ['setState', 'started'],
  'task.set_state': ['setStateById', 'state'],
  'task.duplicate': ['duplicateTask', 'request'],
  'task.assign': ['writeOwnedFields', 'task.assign', { assignee: 'f-assign' }],
  'task.triage': ['writeOwnedFields', 'task.triage', { intake: 'f-triage' }],
  'task.set_stage': ['writeOwnedFields', 'task.set_stage', { stage: 'f-stage' }],
  'task.set_party': ['setPartyWhileEmpty', { party: 'f-party' }],
  'task.set_audience': ['writeOwnedFields', 'task.set_audience', { audience: 'f-audience' }],
  'task.set_scores': ['setScores', { impact: 7 }],
  'task.set_adhoc': ['setAdHoc', { ad_hoc: true }],
  'task.set_category': ['setCategory', { category: 'seo' }],
  'task.share_with_client': ['shareWithClient'],
  'task.revoke_client_share': ['revokeClientShare'],
  'task.reparent': ['reparentTask', 'parent'],
  'task.move': ['moveTask', 'b', 's'],
  'task.rank': ['rankTask', 'after', null],
  'task.trash': ['trashTask', undefined],
  'task.delete': ['deleteTask'],
  'task.request_delete': ['requestDelete', 'why'],
  'task.confirm_delete': ['answerDeleteRequest', 'confirmed', 'q'],
  'task.decline_delete': ['answerDeleteRequest', 'kept', 'q'],
  'task.launch': ['launchTask'],
  'task.take_launch': ['takeLaunchAsPerson'],
  'task.restore': ['restoreTasks', 'batch'],
  'task.purge': ['purgeTasks', 9],
  'settings.set_four_eyes_threshold': [
    'setBusinessSetting',
    'settings.set_four_eyes_threshold',
    5000,
    3,
  ],
  'settings.set_client_sign_off': [
    'setBusinessSetting',
    'settings.set_client_sign_off',
    true,
    undefined,
  ],
  'settings.set_money_step_up': [
    'setBusinessSetting',
    'settings.set_money_step_up',
    false,
    undefined,
  ],
  'settings.set_priority_stages': [
    'setBusinessSetting',
    'settings.set_priority_stages',
    ['trust', 'advocacy'],
    7,
  ],
  'settings.set_conversation_window': [
    'setBusinessSetting',
    'settings.set_conversation_window',
    14,
    undefined,
  ],
  'settings.set_retention_window': [
    'setBusinessSetting',
    'settings.set_retention_window',
    90,
    undefined,
  ],
  'privacy.record_incident': ['recordIncident', 'request'],
  'legal.draft_version': ['draftVersion', 'request'],
  'legal.approve_version': ['approveVersion', 'request'],
  'legal.publish_version': ['publishVersion', 'request'],
  'privacy.set_overseas_service': ['setService', 'request'],
  'privacy.set_data_class': ['setClass', 'request'],
  'credential.issue': ['issueCredential', 'request'],
  'credential.revoke': ['revokeCredential', 'request'],
  'operations.record_gate_item': ['recordGateItem', 'request'],
  'operations.change_installation_mode': ['changeInstallationMode', 'request'],
  'operations.record_capture_pool_review': ['recordCapturePoolReview', 'request'],
  'client.create': ['createClientRecord', 'request'],
  'client_tag.rename': ['manageClientTag', 'request'],
  'client_tag.delete': ['manageClientTag', 'request'],
  'client.import': ['importClient', 'request'],
  'record.create': ['createRecord', 'request'],
  'onboarding.start': ['startOnboarding', 'request'],
  'onboarding.step_result': ['recordStepResult', 'request'],
  'onboarding.restart': ['restartOnboarding', 'request'],
  'client.set_ai_permission': ['setClientAiPermission', 'request'],
  'client.set_privacy': ['setClientPrivacy', 'request'],
  'client.bind_site': ['bindClientSite', 'request'],
  'client.archive': ['setClientArchived', 'request'],
  'client.unarchive': ['setClientArchived', 'request'],
  'record.set_external_id': ['setRecordExternalId', 'request'],
  'record.update': ['updateRecord', 'request'],
  'record.link': ['recordLink', 'request'],
  'record.unlink': ['recordUnlink', 'request'],
  'record.set_main_contact': ['recordSetMainContact', 'request'],
  'questionnaire.answer': ['answerQuestionnaire', 'request'],
  'questionnaire.submit': ['submitQuestionnaire', 'request'],
  'questionnaire.upgrade': ['upgradeQuestionnaire', 'request'],
  'voice_pack.publish': ['publishPack', 'request'],
  'voice_review.verdict': ['reviewSample', 'request'],
  'voice_review.feedback': ['reviewFeedback', 'request'],
  'voice_review.request_refinement': ['askRefinement', 'request'],
  'voice_review.finish': ['finishPack', 'request'],
  'voice_pack.mark_ready': ['finishPack', 'request'],
  'voice_pack.publish_page': ['publishPage', 'request'],
  'voice_pack.portrait': ['portrayPack', 'request'],
  'client_login.invite': ['clientLoginAct', 'request'],
  'client_login.resend': ['clientLoginAct', 'request'],
  'client_login.revoke': ['clientLoginAct', 'request'],
  'questionnaire.import': ['importQuestionnaire', 'request'],
  'access.grant': ['grantOnAccess', 'request'],
  'access.grant_preset': ['grantPresetOnAccess', 'request'],
  'access.revoke': ['revokeGrantOnAccess', 'grant'],
  'access.end': ['endAccessOnSettings', 'request'],
  'secret.set': ['setCustodySecret', 'request'],
  'secret.clear': ['clearCustodySecret', 'request'],
  'access.reset_factor': ['resetFactorOnSettings', 'request'],
  'connector.repair': ['startConnectorRepair', 'request'],
  'mandate.file': ['fileMandate', 'request'],
  'mandate.revoke': ['revokeStandingMandate', 'request'],
  'graduation.promote': ['promoteClass', 'request'],
  'graduation.demote': ['demoteClass', 'request'],
  'grant.revoke': ['revokeGrantAsManager', 'grant'],
  'delegation.revoke': ['revokeDelegationAsManager', 'delegation'],
  'task.cancel': ['cancelOnTask', 'request'],
  'task.restart': ['restartOnTask', 'request'],
  'task.heartbeat': ['heartbeatOwnLease', 'request'],
  'task.dispatch': ['dispatchOwnLease', 'request'],
  'task.observe': ['observeOwnLease', 'request'],
  'budget.top_up': ['topUpOnTask', 'request'],
  'budget.record_outcome': ['recordOutcomeOnTask', 'request'],
  'budget.write_off': ['writeOffOnTask', 'request'],
  'live_correction.request': ['requestLiveCorrection', 'request'],
  'live_correction.decide': ['decideLiveCorrection', 'request'],
  'live_correction.revert': ['askLiveRevert', 'request'],
  'live_correction.record_review': ['recordReview', 'request'],
  'settings.set_single_operator': ['setSingleOperator', 'request'],
  'review.open': ['openReview', 'request'],
  'review.capture': ['askReviewCapture', 'request'],
  'review.capture_claim': ['claimCaptureAsPerson', 'request'],
  'review.capture_land': ['landCaptureAsPerson', 'request'],
  'review.carry_pins': ['carryPinsAsPerson', 'request'],
  'review.pin_comment': ['pinComment', 'request'],
  'media.store_read_back': ['storeReadBack', 'request'],
  'media.upload_start': ['startUpload', 'request'],
  'media.upload_parts': ['uploadParts', 'request'],
  'media.upload_complete': ['completeUpload', 'request'],
  'media.upload_abandon': ['abandonUpload', 'request'],
  'review.propose_change': ['proposeChange', 'request'],
  'review.decide_change': ['decideChange', 'request'],
  'review.make_change_task': ['makeChangeTaskAsPerson', 'request'],
  'review.decide': ['decideReview', 'request'],
  'review.record_astra_review': ['recordAstraReview', 'request'],
  'review.record_run_review': ['refusePersonRunReview', 'request'],
  'settings.set_live_correction_approver': [
    'setBusinessSetting',
    'settings.set_live_correction_approver',
    null,
    undefined,
  ],
  'task.set_type': ['setTaskType', 'request'],
  'map.revise': ['reviseMap', 'request'],
  'map.scope': ['scopeMap', 'request'],
  'activation.change': ['changeActivationAsPerson', 'request'],
  'definition.release': ['releaseDefinitionVersion', 'request'],
  'activation.adopt': ['adoptActivationVersion', 'request'],
  'activation.roll_back': ['rollBackActivation', 'request'],
  'activation.turn_off': ['turnOffActivationAsPerson', 'request'],
  'approval.revoke': ['revokeStandingApproval', 'request'],
  'map.chart': ['chartMap', 'request'],
  'task.set_blocking': ['setBlocking', 'request'],
  'task.claim': ['claimTicket'],
  'map.graduate': ['graduateFog', 'request'],
  'task.resolve': ['resolveTicket', 'request'],
  'task.close_out_of_scope': ['closeOutOfScope', 'request'],
  'budget.set_planning_cap': ['setPlanningCap', 'request'],
  'task.check': ['checkOwnLease', 'request'],
  'conversation.start': ['startConversation', 'request'],
  'conversation.message': ['messageConversation', 'request'],
  'conversation.rename': ['renameConversation', 'request'],
  'conversation.set_scope': ['setConversationScope', 'request'],
  'conversation.set_model': ['setModel', 'request'],
  'conversation.archive': ['archiveConversation', 'request'],
  'conversation.unarchive': ['unarchiveConversation', 'request'],
  'model.call': ['refuseModelCallAsPerson', 'request'],
  'run.end': ['refuseRunEndAsPerson', 'request'],
  'run.top_up': ['topUpOnRun', 'request'],
  'run.end_at_budget_stop': ['endOnRun', 'request'],
  'run.revise_state': ['reviseStateOnRun', 'request'],
  'run.child_handback': ['refuseChildWorkAsPerson', 'request'],
  'run.delegate_child': ['refuseChildWorkAsPerson', 'request'],
  'time.start': ['startTime', 't-start'],
  'time.stop': ['stopTime', 't-stop', 'e-stop'],
  'time.log': ['logTimeEntry', 't-log', '1h', 'n-log'],
  'time.set_note': ['setEntryNote', 'e-note', 'n-note'],
  'time.delete': ['deleteEntry', 'e-delete'],
  'tag.create': ['createTagNamed', 'n-tag'],
  'tag.archive': ['archiveTagNamed', 'g-archive'],
  'tag.unarchive': ['unarchiveTagNamed', 'g-unarchive'],
  'docs.create_folder': ['fileDocsFolder', 'request'],
  'docs.create_page': ['fileDocsPage', 'request'],
  'docs.update_page': ['reviseDocsPage', 'request'],
  'docs.rename_folder': ['renameFolder', 'request'],
  'docs.move_folder': ['moveFolder', 'request'],
  'form.create': ['makeForm', 'request'],
  'form.save_draft': ['saveDraft', 'request'],
  'form.publish': ['publishDraft', 'request'],
  'form.close': ['closeForm', 'request'],
  'form.reopen': ['reopenForm', 'request'],
  'agent.create': ['makeAgent', 'n-agent'],
  'agent.rename': ['renameOwnAgent', 'a-rename', 'n-rename'],
  'task.add_tag': ['addTagToTask', 'r-add', 'g-add'],
  'task.remove_tag': ['removeTagFromTask', 'r-remove', 'g-remove'],
  'session.end': ['endOwnSession', 'request'],
  'preference.save': ['saveOwnPreference', 'appearance', 'dark'],
  'preference.dismiss_tip': ['dismissOwnTip', 'request'],
  'inbox.seen': ['stampOwnSeen', 'item'],
  'inbox.mark_read': ['markEntriesRead', ['item']],
  'task.mark_read': ['markTaskRead', 'task', 'then', 'internal'],
  'chat.send_direct': ['sendDirect', 'mate', 'hello', undefined, undefined],
  'chat.mark_read': ['markOwnRead', 'talk', 'then', undefined],
  'chat.react': ['reactToMessage', 'message', '👍', true],
  'chat.join': ['joinChannel', 'channel'],
  'chat.start_group': ['startGroupConversation', 'crew', ['m1', 'm2'], true],
  'chat.send_group': ['sendGroupMessage', 'group', 'hi all', undefined, undefined],
  'chat.rename_group': ['renameGroupConversation', 'group', 'crew 2', 'Plans'],
  'chat.change_members': ['changeGroupConversationMembers', 'group', 'request'],
  'chat.leave': ['leaveGroupConversation', 'group'],
  'notifications.set_channel': ['setNotificationChannel', 'request'],
  'invitation.create': ['invitationAct', 'request'],
  'invitation.resend': ['invitationAct', 'request'],
  'invitation.revoke': ['invitationAct', 'request'],
};

const untargetedWrites = COMMAND_SURFACE.filter(
  (command) => command.kind === 'write' && !command.targetsExistingRecord,
).map((command) => command.name);

/** One fact off every row that states it, by command name. */
function view<T>(fact: (row: (typeof COMMAND_SURFACE)[number]) => T | undefined) {
  return Object.fromEntries(
    COMMAND_SURFACE.flatMap((row) => {
      const value = fact(row);
      return value === undefined ? [] : [[row.name, value]];
    }),
  );
}

const RUNTIME_SHAPED = view((row) => row.runtimeShaped);
const UNTARGETED_IDENTIFIERS = view((row) => row.untargetedIdentifiers);
const agentReach = (reach: readonly string[]) =>
  COMMAND_SURFACE.filter((row) => reach.includes(row.agent))
    .map((row) => row.name)
    .toSorted();

describe('the per-command tables at 06ab232', () => {
  it('shapes the pinned runtime identifiers for exactly the pinned commands', () => {
    expect({ ...RUNTIME_SHAPED }).toStrictEqual(PINNED_RUNTIME_SHAPED);
  });

  it('checks the declared identifiers on every untargeted write', () => {
    const table: Readonly<Record<string, unknown>> = UNTARGETED_IDENTIFIERS;
    expect(
      Object.keys(table).filter((name) => !untargetedWrites.includes(name as CommandName)),
    ).toStrictEqual([]);
    const seen = Object.fromEntries(
      untargetedWrites.map((name) => [name, table[name] ?? 'unchecked']),
    );
    expect(seen).toStrictEqual(PINNED_UNTARGETED_IDENTIFIERS);
  });

  it('exempts exactly the pinned commands from an expected revision', () => {
    expect([...NEEDS_NO_EXPECTED_REVISION].toSorted()).toStrictEqual(
      PINNED_NEEDS_NO_EXPECTED_REVISION,
    );
  });

  it('lets an agent reach exactly the pinned commands and before-pickup subset', () => {
    expect(agentReach(['delegated', 'before-pickup'])).toStrictEqual(PINNED_AGENT_SURFACE);
    expect(agentReach(['before-pickup'])).toStrictEqual(PINNED_BEFORE_PICKUP);
    expect([...AGENT_SURFACE].toSorted()).toStrictEqual(PINNED_AGENT_SURFACE);
    expect([...BEFORE_PICKUP].toSorted()).toStrictEqual(PINNED_BEFORE_PICKUP);
  });
});

describe('the per-command requests and handlers at 06ab232', () => {
  it('pins a request for every write in the surface', () => {
    const writes = COMMAND_SURFACE.filter((command) => command.kind === 'write').map(
      (command) => command.name,
    );
    expect(REQUESTS.map((request) => request.command).toSorted()).toStrictEqual(writes.toSorted());
    expect(Object.keys(PINNED_HANDLERS).toSorted()).toStrictEqual(writes.toSorted());
  });
});

describe('the per-command tables at 06ab232', () => {
  it.each(REQUESTS.map((request) => [request.command, request] as const))(
    'hands %s to the same handler with the same operands',
    async (name, request) => {
      calls.length = 0;
      const tx = {} as TenantQuery;
      const context = {} as CommandContext;
      await handleCommand(tx, context, request);
      expect(calls).toHaveLength(1);
      const [call] = calls;
      const operands = call?.operands.map((operand) => (operand === request ? 'request' : operand));
      expect([call?.handler, ...(operands ?? [])]).toStrictEqual(PINNED_HANDLERS[name]);
    },
  );
});
