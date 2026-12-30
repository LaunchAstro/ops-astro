// SPDX-License-Identifier: AGPL-3.0-only
//
// Root ruling 3 (ROOT-906613f-RULINGS.md, section 3) and ledger I03: every
// declared operation stays in the matrix. The (c) and (d) cells swap a task
// `recordId`, which reaches 17 of the 75. For each of the other 58 this file
// names where its target comparison is executed instead, or why it has none,
// once, so the matrix row and the case it points at cannot drift apart:
// `identifier-negatives.test.ts` titles its cases from `CASE` below. A harness, not a suite.

import type { CommandName } from '../../packages/core-wire/src/surface.ts';
import { FORM_ALTERNATIVES } from './form-operations.ts';
import { TARGET_FREE } from './cd-target-free.ts';
export { TARGET_FREE };

/** The executed identifier-negatives cases a matrix row can point at, by title. */
export const CASE = {
  control: 'refuses foreign and fabricated control identifiers alike',
  gate: 'refuses a foreign and a fabricated gate NOT_FOUND, as contract 8.2 case 1 names it',
  board: 'refuses a board read on a foreign or fabricated board, never an empty success',
  agent: 'refuses the agent alike on foreign, fabricated and in-business operands',
  pickup: 'refuses a pickup alike on a foreign, a fabricated and a claimed reservation',
  time: 'refuses a foreign and a fabricated task or time entry alike on the time commands',
  tag: 'refuses foreign and fabricated task or client tags alike',
  duplicate: 'refuses a duplicate of a foreign and a fabricated task alike',
  targetFree: 'refuses a target a target-free operation has no use for (SC2 reading)',
  liveCorrection: 'refuses a foreign and a fabricated correction or task alike (C80)',
  review: 'refuses a foreign and a fabricated task, revision, review or picture alike (C35)',
  changeRequest: 'refuses a foreign and a fabricated pin or change request alike (C57)',
  docs: 'refuses a foreign and a fabricated folder or page alike (#2493)',
  media: 'refuses a foreign and a fabricated task or upload alike on the media commands (#2123)',
  reviewDecision:
    'refuses a foreign and a fabricated review alike on the decision commands (C35-X)',
  conversation:
    'refuses a foreign and a fabricated conversation alike, NOT_FOUND byte for byte (AW-03)',
} as const;

/** The sixty-five identifier-bearing operations outside (c) and (d): operand and executed case. */
export const IDENTIFIER_BEARING: Readonly<
  Partial<Record<CommandName, readonly [operand: string, kase: keyof typeof CASE]>>
> = {
  'task.cancel': ['lineageId and recordId', 'control'],
  'task.restart': ['lineageId and recordId', 'control'],
  'task.restore': ['batchId', 'control'],
  'grant.revoke': ['grantId', 'control'],
  'secret.clear': ['secretId', 'control'],
  'connector.repair': ['connectionId', 'control'],
  'mandate.file': ['clientId', 'control'],
  'mandate.revoke': ['mandateId', 'control'],
  'graduation.promote': ['classId', 'control'],
  'graduation.demote': ['classId', 'control'],
  'delegation.revoke': ['delegationId', 'control'],
  'task.decide': ['gateId', 'gate'],
  'task.accept_plan': ['gateId', 'gate'],
  'task.board': ['board', 'board'],
  'task.heartbeat': ['leaseId', 'agent'],
  'task.dispatch': ['leaseId', 'agent'],
  'task.observe': ['leaseId', 'agent'],
  'task.receipt': ['attemptId', 'control'],
  'task.check': ['leaseId', 'agent'],
  'task.handback': ['leaseId', 'agent'],
  'model.call': ['leaseId', 'agent'],
  'run.delegate_child': ['leaseId', 'agent'],
  // #1623 R1: the worker's own stop, by the lease its delegation holds.
  'run.end': ['leaseId', 'agent'],
  'task.pickup': ['reservationId', 'pickup'],
  'budget.top_up': ['recordId', 'control'],
  'budget.record_outcome': ['attemptId', 'control'],
  'budget.write_off': ['attemptId', 'control'],
  'live_correction.request': ['taskId', 'liveCorrection'],
  'live_correction.decide': ['correctionId', 'liveCorrection'],
  'live_correction.read': ['correctionId', 'liveCorrection'],
  'live_correction.receipts': ['correctionId', 'liveCorrection'],
  'live_correction.revert': ['correctionId', 'liveCorrection'],
  'live_correction.record_review': ['correctionId', 'liveCorrection'],
  'review.open': ['taskId', 'review'],
  'review.capture': ['revisionId', 'review'],
  'review.pin_comment': ['revisionId', 'review'],
  'review.read': ['reviewId', 'review'],
  // #2123: a start names the task its upload goes on; the rest name the upload.
  'media.upload_start': ['taskId', 'media'],
  'media.upload_parts': ['assetId', 'media'],
  'media.upload_complete': ['assetId', 'media'],
  'media.upload_abandon': ['assetId', 'media'],
  // C35's worker writes go by the lease, as a check does; the landed picture by its id.
  'review.capture_claim': ['leaseId and revisionId', 'agent'],
  'review.capture_land': ['leaseId and revisionId', 'agent'],
  'review.carry_pins': ['leaseId and revisionId', 'agent'],
  'review.picture': ['pictureId', 'review'],
  'review.propose_change': ['commentId', 'changeRequest'],
  'review.decide_change': ['changeRequestId', 'changeRequest'],
  'review.make_change_task': ['changeRequestId', 'changeRequest'],
  'review.decide': ['reviewId', 'reviewDecision'],
  'review.record_astra_review': ['reviewId', 'reviewDecision'],
  'review.record_run_review': ['revisionId', 'reviewDecision'],
  'conversation.message': ['conversationId', 'conversation'],
  'conversation.read': ['conversationId', 'conversation'],
  // AW-04: the drawer's allowance names the caller's own conversation, or none.
  'conversation.allowance': ['conversationId', 'conversation'],
  'conversation.rename': ['conversationId', 'conversation'],
  'conversation.set_scope': ['conversationId', 'conversation'],
  'conversation.models': ['conversationId', 'conversation'],
  'conversation.set_model': ['conversationId', 'conversation'],
  'conversation.archive': ['conversationId', 'conversation'],
  'conversation.unarchive': ['conversationId', 'conversation'],
  'run.top_up': ['runId and recordId', 'control'],
  'run.end_at_budget_stop': ['runId and recordId', 'control'],
  'run.revise_state': ['runId and recordId', 'control'],
  'time.start': ['taskId', 'time'],
  'time.stop': ['taskId', 'time'],
  'time.log': ['taskId', 'time'],
  'time.set_note': ['entryId', 'time'],
  'time.delete': ['entryId', 'time'],
  'task.add_tag': ['recordId', 'tag'],
  'task.remove_tag': ['recordId', 'tag'],
  // #2209: a tag archived or brought back, by itself.
  'client_tag.rename': ['tagRecordId', 'tag'],
  'client_tag.delete': ['tagRecordId', 'tag'],
  'tag.archive': ['tagId', 'tag'],
  'tag.unarchive': ['tagId', 'tag'],
  'docs.create_folder': ['parentId', 'docs'],
  'docs.create_page': ['folderId', 'docs'],
  'docs.update_page': ['pageId', 'docs'],
  'docs.rename_folder': ['folderId', 'docs'],
  'docs.move_folder': ['folderId', 'docs'],
  'docs.page': ['pageId', 'docs'],
  'legal.approve_version': ['versionId', 'control'],
  'legal.publish_version': ['versionId', 'control'],
  'credential.revoke': ['credentialId', 'control'],
  'access.grant': ['holderId and clientId', 'control'],
  // #2559: Give staff access, by its person.
  'access.grant_preset': ['holderId', 'control'],
  'access.revoke': ['grantId', 'control'],
  'access.end': ['holderId', 'control'],
  'access.reset_factor': ['holderId', 'control'],
  // C60: a client's privacy settings, by its client.
  'client.set_privacy': ['clientId', 'control'],
  'client.set_ai_permission': ['clientId', 'control'],
  'client.ai_permission': ['clientId', 'control'],
  // #2316: a client's site and pages, by its client.
  'client.bind_site': ['clientId', 'control'],
  // #2209: a client archived or brought back, by its client.
  'client.archive': ['clientId', 'control'],
  'client.unarchive': ['clientId', 'control'],
  // #2642: a client's record read, and its facts changed, by the client record.
  'record.get': ['recordId', 'control'],
  // #3342: a client's enquiries read, by its client.
  'enquiry.list': ['clientId', 'control'],
  ...FORM_ALTERNATIVES,
  'record.update': ['recordId', 'control'],
  // #2644: a client's contact added, by the client record it names, and its links.
  'record.create': ['clientRecordId', 'control'],
  'record.link': ['recordId', 'control'],
  'record.unlink': ['recordId', 'control'],
  'record.set_main_contact': ['recordId', 'control'],
  // #2643: a client's Xero contact pasted, by the client record.
  'record.set_external_id': ['recordId', 'control'],
  // #2715: a client's brand voice answers, saved and read by the client they belong to.
  'questionnaire.answer': ['clientId', 'control'],
  'questionnaire.get': ['clientId', 'control'],
  'questionnaire.handoff': ['clientId', 'control'],
  'questionnaire.submit': ['clientId', 'control'],
  'questionnaire.upgrade': ['clientId', 'control'],
  'voice_pack.get': ['clientId', 'control'],
  'voice_pack.publish': ['clientId', 'control'],
  'voice_review.verdict': ['clientId', 'control'],
  'voice_review.feedback': ['clientId', 'control'],
  'voice_review.request_refinement': ['clientId', 'control'],
  'voice_review.finish': ['clientId', 'control'],
  'voice_pack.mark_ready': ['clientId', 'control'],
  'voice_pack.feedback': ['clientId', 'control'],
  'voice_pack.page': ['pageId', 'control'],
  'voice_pack.portrait': ['clientId', 'control'],
  'voice_pack.publish_page': ['pageId', 'control'],
  // A client's login to its questionnaire: invited, resent, revoked and read by the client.
  'client_login.invite': ['clientId', 'control'],
  'client_login.resend': ['clientId', 'control'],
  'client_login.revoke': ['clientId', 'control'],
  'client_login.get': ['clientId', 'control'],
  // The voice app's answers copied onto a client of this business.
  'questionnaire.import': ['clientId', 'control'],
  'task.duplicate': ['recordId', 'duplicate'],
  'inbox.seen': ['itemId', 'control'],
  // C33: a version and an activation, and a definition to release on.
  'activation.change': ['versionId and activationId', 'control'],
  'definition.release': ['definitionId', 'control'],
  'onboarding.start': ['clientId', 'control'],
  'onboarding.step_result': ['recordId', 'control'],
  'onboarding.restart': ['recordId', 'control'],
  'onboarding.read': ['clientId', 'control'],
  // C52-A: an activation and the version it adopts, and an approval to revoke.
  'activation.adopt': ['activationId and versionId', 'control'],
  'activation.roll_back': ['activationId', 'control'],
  'activation.turn_off': ['activationId', 'control'],
  'approval.revoke': ['approvalId', 'control'],
  // Assign to AI: bravo's agent, renamed from alpha.
  'agent.rename': ['agentId', 'control'],
};

/** Identifier-bearing operations compared in their own isolation suite, not identifier-negatives. */
const OWN_SUITE: Readonly<Partial<Record<CommandName, readonly [operand: string, suite: string]>>> =
  {
    'chat.send_direct': ['teammateId', 'c71-d-isolation'],
    'chat.messages': ['conversationId', 'c71-d-isolation'],
    'chat.mark_read': ['conversationId', 'c71-d-isolation'],
    'inbox.mark_read': ['itemIds', 'a-read-mention-leaves-the-bell'],
    'task.mark_read': ['recordId', 'a-read-task-mention-leaves-the-bell'],
    'chat.start_group': ['members', 'c71-g-isolation'],
    'chat.send_group': ['conversationId', 'c71-g-isolation'],
    'chat.rename_group': ['conversationId', 'c71-g-isolation'],
    'chat.change_members': ['conversationId', 'c71-g-isolation'],
    'chat.react': ['messageId', 'chat-reactions'],
    'chat.join': ['conversationId', 'chat-open-channels'],
    'chat.leave': ['conversationId', 'c71-g-isolation'],
  };

/**
 * A client's private references, by the operand compared and the suite that compares it. They keep
 * their own rows, with the suite's whole file name, so OWN_SUITE's naming can change apart.
 */
const REFERENCE_ROWS: Readonly<
  Partial<Record<CommandName, readonly [operand: string, suite: string]>>
> = {
  'reference.import': ['clientId', 'client-references-import'],
  'reference.upload_start': ['clientId', 'client-references-isolation'],
  'reference.upload_parts': ['referenceId', 'client-references-isolation'],
  'reference.upload_complete': ['referenceId', 'client-references-isolation'],
  'reference.annotate': ['referenceId', 'client-references-isolation'],
  'reference.list': ['clientId', 'client-references-read'],
  'reference.sign_read': ['referenceId', 'client-references-read'],
  'reference.remove': ['referenceId', 'client-references-read'],
};

/** A reference operation's row, read apart from OWN_SUITE's file-name template. */
function referenceRow(name: CommandName): string | undefined {
  const row = REFERENCE_ROWS[name];
  if (row === undefined) return undefined;
  const [operand, suite] = row;
  return (
    `executed alternative: ../records/${suite}.test.ts compares a foreign ` +
    `and a fabricated ${operand} by status and raw bytes, audited at home`
  );
}

/** An agent login's own operation: a person is refused by design, so the comparison runs on the agent entry. */
const AGENT_ENTRY: Readonly<Partial<Record<CommandName, string>>> = {
  'task.take_launch':
    'executed alternative: taking-a-launch-is-the-launched-agents-alone.test.ts compares ' +
    'another agent’s launchId and a fabricated one by the whole refusal, on the agent entry',
};

/** The named row for one the (c) and (d) cells miss; `undefined` if unknown (the matrix throws). */
export function alternativeFor(name: CommandName): string | undefined {
  const bearing = IDENTIFIER_BEARING[name];
  if (bearing !== undefined) {
    const [operand, kase] = bearing;
    return (
      `executed alternative: identifier-negatives.test.ts "${CASE[kase]}" compares a foreign ` +
      `and a fabricated ${operand} by status and raw bytes, audited at home (ledger I03)`
    );
  }
  const row = referenceRow(name) ?? AGENT_ENTRY[name];
  if (row !== undefined) return row;
  const own = OWN_SUITE[name];
  if (own !== undefined) {
    return (
      `executed alternative: ${own[1]}.test.ts compares a foreign and a fabricated ` +
      `${own[0]} by status and raw bytes, audited at home`
    );
  }
  if (name === 'run.child_handback') {
    // AW-11: the body names nothing; the target is the helper's own child credential.
    return (
      'executed alternative: aw-11-child-commands-isolation.test.ts "another business" ' +
      "compares another business's child credential and a fabricated one by status and bytes"
    );
  }
  if (name === 'invitation.resend' || name === 'invitation.revoke') {
    // C39-T: the invitation is the target, not a task.
    return (
      'executed alternative: c39-t-invitation-refusals.test.ts "C39-T isolation" compares ' +
      "another business's invitation and a fabricated one by code and raw bytes"
    );
  }
  if (name === 'automation.history') {
    // #1741: the activation is the target, not a task.
    return (
      'executed alternative: an-activation-history-is-kept-to-settings-readers-of-its-own-business.test.ts ' +
      "compares another business's activation and a fabricated one by status and body"
    );
  }
  if (TARGET_FREE.some(([op]) => op === name)) {
    return (
      `not applicable: target-free (SC2, root ruling 3); identifier-negatives.test.ts ` +
      `"${CASE.targetFree}" proves no foreign effect and refuses an aimed recordId`
    );
  }
  return undefined;
}
