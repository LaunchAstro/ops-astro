// SPDX-License-Identifier: AGPL-3.0-only
import { PACK_PROBE } from '../records/questionnaire-pack-made-up.ts';
import {
  MARK_READY_PROBE,
  REVIEW_PROBES,
  isReviewName,
} from '../records/questionnaire-review-made-up.ts';
import { REFERENCE_UPLOAD, referenceImportBody } from './reference-bodies.ts';
//
// The positive control's fixed recipes: the declarations whose minimal valid
// body is the same literal every time. `role-case-positive-body.ts` answers
// these (through `role-case-setup.ts`) before its switch; every body that needs a record made first stays
// there. The probe body's operands are here too.

import { randomUUID } from 'node:crypto';
import type { CommandName } from '../../packages/core-wire/src/surface.ts';
import { breachDrillBody, childProbe } from './role-case-bodies.ts';

type Body = Readonly<Record<string, unknown>>;

// An empty body, and no `expectedRevision`: `business_settings` has no revision column,
// and `session.capabilities` reports the caller's own grants. The admin holds what each
// asks: `settings:read`, `access:manage` and `operations:read` (C55, INB-1e), and a live
// grant of any kind for `session.capabilities`, `client.list` (C32) and the inbox (INB-1d).
// The person menu's two (C23) and the caller's own preferences (MP-2-11a) are its own.
// The caller's own inbox (INB-1d) needs a live grant of any kind, as above;
// `inbox.unattended` needs `operations:read`, which the seed grants the admin (INB-1e, C55).
const EMPTY: readonly CommandName[] = [
  // The pending gates the admin may decide: the admin holds `decide` on the
  // whole business, so the list answers (MP-6-1).
  'gate.pending',
  // The bin (#2346), asked as `gate.pending` is: the admin's `decide` answers it.
  'task.bin',
  'task.queue',
  'person.list',
  'team.list',
  'settings.read',
  'session.capabilities',
  'session.person',
  'session.portal',
  'session.end',
  'preference.read',
  // The caller's own running timer (#636): no operand.
  'time.running',
  // Who is timing what now (#3660): no operand; `teamTimersCaller` sends it, as ada is a member.
  'time.team',
  'access.read',
  'operations.read',
  'client.list',
  'client.board',
  // #2703: the business's services, no operand.
  'service.list',
  // The business's client tags, no operand.
  'client_tag.list',
  'inbox.read',
  'inbox.count',
  'inbox.unattended',
  'task.unread',
  // C39-T's `invitation.list` asks `access:share`, which the admin holds.
  'invitation.list',
  // Settings > Access's agent credentials (#1837): the admin holds `credential:write`
  // and `access:manage` business-wide, so every person's live credential is listed.
  'credential.list',
  // The reader's own to-dos (MP-7-1): no operand.
  'task.todos',
  // The reader's own team conversations (C71-D): no operand.
  'chat.channels',
  'chat.conversations',
  // Skill costing (MP-14-9): `finance:read`, no operand.
  'finance.skill_costs',
  // The caller's own agents (Assign to AI): no operand.
  'agent.mine',
  // The corrections the admin's run:write and task:read reach (#1694): no operand.
  'live_correction.list',
  // The reviews the reader's review:read covers: no operand.
  'review.list',
];

export const FIXED_BODIES: Readonly<Partial<Record<CommandName, Body>>> = {
  ...Object.fromEntries(EMPTY.map((name) => [name, {}])),
  'media.store_read_back': { hint: 'oc' },
  'task.create': { fields: { title: 'the admin creates a task' } },
  'task.board': { board: null },
  'task.ledger': { timeZone: 'UTC' },
  'preference.save': { preference: 'appearance', value: 'dark' },
  'preference.dismiss_tip': { page: 'agency:inbox', tip: 'triage', version: 1 },
  // A word no audit row carries, so digest-only is checked on it.
  'task.search': { query: 'brochure' },
  // Self-scoped (INB-1e): in-app is always on, the one mode it takes.
  'notifications.set_channel': { channel: 'in_app', mode: 'on' },
  'preset.plan': { recordTypeKey: 'task', presetKey: 'acceptance', fields: [] },
  'definition.attribution': { digest: 'a'.repeat(64) },
  'settings.set_four_eyes_threshold': { value: 1200 },
  // Off, the default: since AW-08 the setting holds every launch and
  // dispatch in the business, and this world's other cells decide.
  'settings.set_client_sign_off': { value: false },
  'settings.set_money_step_up': { value: true },
  'settings.set_single_operator': { value: false },
  // Inside C122-1's bounds whichever runs first: seven or more, and the
  // retention window never below the conversation window.
  'settings.set_conversation_window': { value: 14 },
  'settings.set_retention_window': { value: 90 },
  'settings.set_priority_stages': { value: ['sales'] },
  // The agents' cost log (MP-14-6) takes its period.
  'finance.agent_costs': { from: '2026-01-01T00:00:00.000Z', to: '2100-01-01T00:00:00.000Z' },
  // The caller's own time in one week (#2535); the admin holds a live grant.
  'time.mine': { since: '2026-11-30T00:00:00.000Z', until: '2026-12-07T00:00:00.000Z' },
  // Assign to AI: every member makes an agent of their own, named.
  'agent.create': { name: 'The caller’s agent' },
};

/** The reads' own operands, which the probe body sends as the positive body does. */
const READ_OPERANDS: ReadonlySet<CommandName> = new Set<CommandName>([
  'task.board',
  'task.search',
  'task.ledger',
  'preset.plan',
  'definition.attribution',
  'finance.agent_costs',
  'time.mine',
]);

/** A client's login: a well-formed client id, and for an invite a well-formed contact id. */
const clientLoginOperands = (name: CommandName): Body =>
  name === 'client_login.invite'
    ? { clientId: randomUUID(), contactRecordId: randomUUID() }
    : { clientId: randomUUID() };

/** A well-formed voice app space with no client named: the copy's probe body. */
const IMPORT_PROBE = {
  spaceCode: 'space-probe',
  version: 'voice-2026-10-22-v5',
  answers: { q_9b3091711feb: { main: 'A probe', followup: '', note: '' } },
  submittedAt: null,
  referenceCount: 0,
} as const;

/** #2715, #2982, #3342: reads and acts that take only a well-formed client id. */
const CLIENT_ID_ONLY: ReadonlySet<string> = new Set([
  'enquiry.list',
  'questionnaire.handoff',
  'questionnaire.get',
  'questionnaire.submit',
  'voice_pack.get',
  'voice_pack.feedback',
  'client.ai_permission',
  'onboarding.read',
]);

function referenceProbe(name: CommandName): Body {
  if (name === 'reference.import') return referenceImportBody(randomUUID());
  if (name === 'reference.list') return { clientId: randomUUID() };
  if (name === 'reference.upload_start') return { clientId: randomUUID(), ...REFERENCE_UPLOAD };
  if (name === 'reference.annotate')
    return { referenceId: randomUUID(), field: 'likes', value: 'A probe' };
  return { referenceId: randomUUID() };
}

/** A voice pack's own acts (#2739) and its client's review of it (#2740), at a made-up id. */
function voiceProbe(name: CommandName): Body {
  if (isReviewName(name)) return { ...REVIEW_PROBES[name], clientId: randomUUID() };
  if (name === 'voice_pack.page') return { pageId: randomUUID() };
  if (name === 'voice_pack.publish_page')
    return { pageId: randomUUID(), expectedVersion: 1, ...MARK_READY_PROBE };
  if (name === 'voice_pack.portrait')
    return { ...MARK_READY_PROBE, clientId: randomUUID(), portrait: 'A probe' };
  if (name === 'voice_pack.mark_ready') return { ...MARK_READY_PROBE, clientId: randomUUID() };
  return { clientId: randomUUID(), ...PACK_PROBE };
}

/**
 * The operands the probe body (`role-case-harness.ts`) adds beyond its record
 * and revision, so a refusal it measures is authority's and not the body's.
 */
export function probeOperands(name: CommandName): Body {
  if (name.startsWith('reference.')) return referenceProbe(name);
  if (READ_OPERANDS.has(name) || name === 'agent.create') return FIXED_BODIES[name] ?? {};
  if (name === 'task.receipt') return { attemptId: randomUUID() };
  if (name === 'review.read') return { reviewId: randomUUID() };
  if (name === 'review.picture') return { pictureId: randomUUID() };
  if (name === 'docs.page') return { pageId: randomUUID() };
  // #2642, #4204: a well-formed client record or form id, so what answers is authority.
  if (name === 'record.get') return { recordId: randomUUID() };
  if (name === 'form.get') return { formId: randomUUID() };
  // #2715: a well-formed client id and, for an answer, a well-formed answer.
  if (name === 'client.set_ai_permission') return { clientId: randomUUID(), enabled: false };
  if (CLIENT_ID_ONLY.has(name)) return { clientId: randomUUID() };
  if (name === 'questionnaire.upgrade')
    return { clientId: randomUUID(), toVersion: 'voice-2026-10-22-v5' };
  if (name.startsWith('voice_')) return voiceProbe(name);
  if (name.startsWith('client_login.')) return clientLoginOperands(name);
  if (name === 'media.store_read_back') return { hint: 'oc' };
  if (name === 'questionnaire.import') return { clientId: randomUUID(), ...IMPORT_PROBE };
  if (name === 'questionnaire.answer') {
    return {
      clientId: randomUUID(),
      version: 'voice-2026-10-22-v5',
      questionCode: 'q_9b3091711feb',
      value: { main: 'A probe', followup: '', note: '' },
    };
  }
  if (name === 'live_correction.read' || name === 'live_correction.receipts') {
    return { correctionId: randomUUID() };
  }
  if (name === 'task.set_state') return { stateId: randomUUID() };
  if (name === 'task.confirm_delete' || name === 'task.decline_delete') {
    return { requestId: randomUUID() };
  }
  if (name === 'task.duplicate') return { client: null, title: 'a copy', stepNames: [] };
  // Well formed, so what answers is authority: the call's operands are read
  // by type before the delegation, as a handback's are (AW-01).
  if (name === 'model.call') {
    return { leaseId: randomUUID(), fence: 1, operation: 'model.replay_compose', fields: [] };
  }
  if (name === 'run.delegate_child') {
    return { leaseId: randomUUID(), fence: 1, ...childProbe(randomUUID()) };
  }
  if (name === 'run.child_handback') return { outcome: 'completed' };
  if (name === 'chat.react') return { messageId: randomUUID(), emoji: '👍', present: true };
  if (name === 'chat.messages' || name === 'chat.join') return { conversationId: randomUUID() };
  if (name === 'automation.history') return { activationId: randomUUID() };
  if (name === 'privacy.draft_breach_notices') return breachDrillBody();
  return {};
}
