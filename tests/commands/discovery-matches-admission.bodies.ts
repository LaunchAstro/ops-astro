// SPDX-License-Identifier: AGPL-3.0-only
//
// The body `discovery-matches-admission.test.ts` sends with each call: what the call needs to
// reach its grant check, naming the rows of the test's world (`.world.ts`) where it has them.

import { randomUUID } from 'node:crypto';
import { PROPOSAL } from '../acceptance/role-case-bodies.ts';
import type { CommandDeclaration, CommandName } from '../../packages/core-wire/src/index.ts';
import {
  taskFor,
  type Body,
  type Standing,
  type World,
} from './discovery-matches-admission.world.ts';

/** The made-up id of a row this world does not hold: the call is judged before it is looked up. */
const NO_ROW = '00000000-0000-4000-8000-00000000000a';

const HANDLER_BODIES: Readonly<Partial<Record<CommandName, Body>>> = {
  'client.set_ai_permission': { enabled: false },
  // One word for itself is refused once the task is read, so this world needs no site.
  'live_correction.request': { page: 'about', word: 'friendly', replacement: 'friendly' },
  'onboarding.start': { templateKey: 'standard' },
  'task.cancel': { reason: 'the test cancels it' },
  'task.duplicate': { title: 'A copy', stepNames: [] },
  'task.propose': PROPOSAL,
  'time.log': { duration: '30m' },
  // A wrong word is refused once the caller is judged, so this world needs no voice pack.
  'voice_review.feedback': {
    packId: NO_ROW,
    whatWorks: 1,
    whatToChange: '',
    otherNotes: '',
    expectedRevision: 0,
  },
  'voice_review.finish': { packId: 'none' },
  'voice_review.request_refinement': { packId: 'none' },
  'voice_review.verdict': {
    packId: NO_ROW,
    sampleId: 'a-1',
    verdict: 'no',
    note: '',
    expectedRevision: 0,
  },
};

/** The body of a write: each identifier its row takes, naming this world's rows where it has one. */
export function writeBody(world: World, session: Standing, row: CommandDeclaration): Body {
  const { name } = row;
  const lineage = name === 'task.restart' ? world.ended.lineage : world.live.lineage;
  const named: Readonly<Record<string, string>> = {
    recordId: name.startsWith('record.') ? world.client : taskFor(world, name),
    clientId: world.client,
    clientRecordId: world.client,
    taskId: world.task,
    lineageId: lineage,
    referenceId: world.references[session],
  };
  const revoked: Readonly<Partial<Record<CommandName, readonly string[]>>> = {
    'delegation.revoke': ['delegationId'],
    'grant.revoke': ['grantId'],
  };
  const fields = revoked[name] ?? row.untargetedIdentifiers ?? ['recordId'];
  return {
    operationId: randomUUID(),
    ...Object.fromEntries(fields.map((field) => [field, named[field] ?? NO_ROW])),
    ...(name === 'task.duplicate' ? { client: world.client } : {}),
    ...HANDLER_BODIES[name],
  };
}

const ZONED = { from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z' };
const PARTY = { name: 'A name', address: 'An address' };

/** The bodies a read is asked with: it is permitted when any of them is served. */
export function readBodies(world: World, standing: Standing, name: CommandName): readonly Body[] {
  const { client, task } = world;
  const bodies: Readonly<Partial<Record<CommandName, readonly Body[]>>> = {
    'automation.history': [{ activationId: NO_ROW }],
    'chat.messages': [{ conversationId: NO_ROW }],
    'client.ai_permission': [{ clientId: client }],
    'client_login.get': [{ clientId: client }],
    'conversation.read': world.conversations.map((conversationId) => ({ conversationId })),
    'definition.attribution': [{ digest: 'a'.repeat(64) }],
    'docs.page': [{ pageId: NO_ROW }],
    'finance.agent_costs': [ZONED],
    'form.get': [{ formId: NO_ROW }],
    'live_correction.read': [{ correctionId: NO_ROW }],
    'live_correction.receipts': [{ correctionId: NO_ROW }],
    'map.frontier': [{ recordId: task }],
    'map.view': [{ recordId: task }],
    'onboarding.read': [{ clientId: client }],
    'preset.plan': [{ recordTypeKey: 'task', presetKey: 'p', fields: [] }],
    'privacy.draft_breach_notices': [
      { incidentId: NO_ROW, oaic: PARTY, people: [PARTY], containment: 'c', steps: 's' },
    ],
    'questionnaire.get': [{ clientId: client }],
    'questionnaire.handoff': [{ clientId: client }],
    'voice_pack.get': [{ clientId: client }],
    'voice_pack.feedback': [{ clientId: client }],
    'voice_pack.page': [{ pageId: NO_ROW }],
    'record.get': [{ recordId: client }],
    'enquiry.list': [{ clientId: client }],
    'reference.list': [{ clientId: client }],
    'reference.sign_read': [{ referenceId: world.references[standing] }],
    'review.picture': [{ pictureId: NO_ROW }],
    'review.read': [{ reviewId: NO_ROW }],
    'task.board': [{ board: null }],
    'task.execution': [{ recordId: task }],
    'task.ledger': [{ timeZone: 'Australia/Brisbane' }],
    'task.mentionable': [{ recordId: task }],
    'task.read': [{ recordId: task }],
    'task.receipt': [{ attemptId: NO_ROW }],
    'task.search': [{ query: 'task' }],
    'time.mine': [{ since: '2026-01-01T00:00:00Z', until: '2026-01-08T00:00:00Z' }],
    'trace.read': [{ recordId: task }],
  };
  return bodies[name] ?? [{}];
}

/** A voice pack's page (#4234) at the client, moved out of its folder: it is judged no further. */
export const voicePageFound = (client: string): readonly (readonly [RegExp, object])[] => [
  [
    /^\s*select 'party' as kind, client_id as id\s+from public\.docs_pages/u,
    { kind: 'party', id: client },
  ],
  [/as "inFolder"/u, { clientId: client, body: '', version: 1, inFolder: false }],
];
