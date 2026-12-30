// SPDX-License-Identifier: AGPL-3.0-only
//
// The matrix's positive recipes for new client onboarding (C41-A): a client
// record, an onboarding started on one, and a result on its first ready
// step; a client record's facts changed (#2642); a client's contact
// brought back, ended and made main (#2644); its Xero contact
// pasted; its brand voice questionnaire read and answered; and a
// login given to its contact, sent again, ended and read (C39-C).
// Each is written through the commands by the caller the context posts as; a
// context that cannot write one gets a fabricated identifier, which the recipe
// survives. Every client takes a name of its own (one name per business). Reached from
// `role-case-positive-body.ts`'s last case, so that file stays under the
// per-file cap; any other name goes on to `laterBody`.
//
// A harness, not a suite: nothing here runs on its own.

import { randomUUID } from 'node:crypto';
import type { CommandName } from '../../packages/core-wire/src/surface.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import type { BodyContext, Prepared } from './role-case-bodies.ts';
import { stopAt } from './role-case-onboarding-stopped.ts';
import { laterBody } from './role-case-automations.ts';
import { editedPage } from './role-case-voice-page.ts';
import type { Target } from './role-case-wayfinder.ts';
import type { Answer } from './world.ts';
import {
  madeUpParts,
  madeUpPortrait,
  madeUpSamples,
} from '../records/questionnaire-pack-made-up.ts';
import { REVIEW_PROBES, isReviewName } from '../records/questionnaire-review-made-up.ts';
import { laterVoiceRelease } from '../records/brand-voice-upgrade-releases.ts';

const detailOf = (answer: Answer): Readonly<Record<string, unknown>> =>
  (answer.body['detail'] as Readonly<Record<string, unknown>> | undefined) ?? {};

const clientName = (): string => `a client the matrix onboards ${randomUUID()}`;

async function newClient(context: BodyContext): Promise<string> {
  const made = await context.asPerson('record.create', {
    type: 'client',
    fields: { name: clientName() },
  });
  const id = detailOf(made)['recordId'];
  return typeof id === 'string' ? id : randomUUID();
}

/** #2644: a fresh client and a contact on it; with `ended`, the contact's link ended first. */
async function clientContact(
  context: BodyContext,
  ended: boolean,
): Promise<{ readonly recordId: string; readonly contactRecordId: string }> {
  const recordId = await newClient(context);
  const added = await context.asPerson('record.create', {
    type: 'person',
    clientRecordId: recordId,
    fields: { name: 'A contact the matrix adds' },
  });
  const id = detailOf(added)['personId'];
  const contactRecordId = typeof id === 'string' ? id : randomUUID();
  if (ended) await context.asPerson('record.unlink', { recordId, contactRecordId });
  return { recordId, contactRecordId };
}

/**
 * A fresh client with the brand voice answers a submit needs, each a note, copied on in one
 * `questionnaire.import`: the submit counts them as it counts saved ones, and the copy is not
 * itself a submission. Saved one by one they took 117 requests, twice a case.
 */
async function voiceReadyClient(context: BodyContext): Promise<string> {
  const clientId = await newClient(context);
  const needed = Math.ceil((VOICE_V5.questions.length * 80) / 100);
  const answer = { main: '', followup: '', note: 'A note the matrix leaves' };
  await context.asPerson('questionnaire.import', {
    clientId,
    spaceCode: 'space-matrix',
    version: VOICE_V5.version,
    answers: Object.fromEntries(
      VOICE_V5.questions.slice(0, needed).map((question) => [question.code, answer]),
    ),
    submittedAt: null,
    referenceCount: 0,
    apply: true,
  });
  return clientId;
}

/** #2739: the first pack of a client who has submitted, made from what the handoff gives. */
async function voicePackBody(context: BodyContext): Promise<Record<string, unknown>> {
  const clientId = await voiceReadyClient(context);
  await context.asPerson('questionnaire.submit', { clientId });
  const read = await context.asPerson('questionnaire.handoff', { clientId });
  const handoff = (read.body['handoff'] ?? {}) as Readonly<Record<string, unknown>>;
  return {
    clientId,
    round: 0,
    fingerprint: handoff['fingerprint'] ?? '0'.repeat(64),
    parts: madeUpParts('The matrix'),
    samples: madeUpSamples('The matrix'),
  };
}

/**
 * #2715: a fresh client's brand voice questionnaire, read, and one answer saved on it; a fresh
 * client answered far enough to submit, then submitted; and one moved to a made-up later
 * release, which is not current, so the other recipes still answer v5.
 */
async function questionnaireBody(
  name:
    | 'questionnaire.get'
    | 'questionnaire.handoff'
    | 'questionnaire.answer'
    | 'questionnaire.submit'
    | 'questionnaire.upgrade'
    | 'questionnaire.import'
    | 'voice_pack.get'
    | 'voice_pack.publish',
  context: BodyContext,
): Promise<Record<string, unknown>> {
  if (name === 'questionnaire.handoff') {
    const clientId = await voiceReadyClient(context);
    await context.asPerson('questionnaire.submit', { clientId });
    return { clientId };
  }
  if (name === 'voice_pack.publish') return await voicePackBody(context);
  if (name === 'questionnaire.submit') return { clientId: await voiceReadyClient(context) };
  if (name === 'questionnaire.upgrade')
    return { clientId: await voiceReadyClient(context), toVersion: laterVoiceRelease() };
  const clientId = await newClient(context);
  if (name === 'questionnaire.get' || name === 'voice_pack.get') return { clientId };
  // A fresh client's voice app space copied onto it.
  if (name === 'questionnaire.import') {
    return {
      clientId,
      spaceCode: 'space-matrix',
      version: VOICE_V5.version,
      answers: { q_9b3091711feb: { main: 'Made-up Matrix Co', followup: '', note: '' } },
      submittedAt: null,
      referenceCount: 0,
      apply: true,
    };
  }
  return {
    clientId,
    version: VOICE_V5.version,
    questionCode: 'q_9b3091711feb',
    value: { main: 'Made-up Matrix Co', followup: '', note: '' },
  };
}

type ClientLoginName =
  'client_login.invite' | 'client_login.resend' | 'client_login.revoke' | 'client_login.get';

const isClientLogin = (name: CommandName): name is ClientLoginName =>
  name.startsWith('client_login.');

/** C39-C: a fresh client's contact with an address, invited to a login (but for the invite). */
async function clientLoginBody(
  name: ClientLoginName,
  context: BodyContext,
): Promise<Record<string, unknown>> {
  const clientId = await newClient(context);
  if (name === 'client_login.get') return { clientId };
  // Each recipe's acts come from a new inviter, so a run of many never meets the hourly limit.
  await context.freshInviter?.();
  const added = await context.asPerson('record.create', {
    type: 'person',
    clientRecordId: clientId,
    fields: { name: 'A contact the matrix invites', email: `matrix-${randomUUID()}@example.test` },
  });
  const id = detailOf(added)['personId'];
  const contactRecordId = typeof id === 'string' ? id : randomUUID();
  if (name === 'client_login.invite') return { clientId, contactRecordId };
  await context.asPerson('client_login.invite', { clientId, contactRecordId });
  return { clientId };
}

async function readyStep(context: BodyContext): Promise<string> {
  const started = await context.asPerson('onboarding.start', {
    clientId: await newClient(context),
    templateKey: 'standard',
  });
  const steps = detailOf(started)['steps'] as
    readonly { readonly taskId: string; readonly state: string }[] | undefined;
  return steps?.find((one) => one.state === 'ready')?.taskId ?? randomUUID();
}

async function stepResultBody(context: BodyContext): Promise<Record<string, unknown>> {
  return { recordId: await readyStep(context), outcome: 'done', result: 'the matrix closed it' };
}

async function aiPermissionBody(name: CommandName, context: BodyContext): Promise<Prepared> {
  return {
    body: {
      clientId: await newClient(context),
      ...(name === 'client.set_ai_permission' ? { enabled: false } : {}),
    },
  };
}

/** Reads of a fresh client: its enquiries (#3342), its onboarding (#4199). None is an answer. */
const FRESH_CLIENT_READS: ReadonlySet<string> = new Set(['enquiry.list', 'onboarding.read']);

/** The recipe for an onboarding operation; any other name has no recipe. */
export async function onboardingBody(
  name: CommandName,
  context: BodyContext,
  target: Target,
): Promise<Prepared> {
  // #2740: a client's own review, which the whole cast is refused (`client-own-caller.ts`).
  if (isReviewName(name))
    return { body: { ...REVIEW_PROBES[name], clientId: await newClient(context) } };
  if (name === 'voice_pack.mark_ready' || name === 'voice_pack.portrait') {
    const graded = await context.gradedPack?.();
    if (graded === undefined) return { exception: 'this harness grades no voice pack (#4209)' };
    if (name === 'voice_pack.mark_ready') return { body: { ...graded } };
    await context.asPerson('voice_pack.mark_ready', graded);
    return { body: { ...graded, portrait: madeUpPortrait('The matrix') } };
  }
  if (name === 'voice_pack.page' || name === 'voice_pack.publish_page') {
    const page = await editedPage(context, await questionnaireBody('voice_pack.publish', context));
    if (name === 'voice_pack.page') return { body: { pageId: page.pageId } };
    return { body: { ...page, expectedVersion: 2 } };
  }
  if (name === 'voice_pack.feedback') return { body: { clientId: await newClient(context) } };
  return await recordBody(name, context, target);
}

async function recordBody(
  name: CommandName,
  context: BodyContext,
  target: Target,
): Promise<Prepared> {
  if (name === 'client.ai_permission' || name === 'client.set_ai_permission')
    return await aiPermissionBody(name, context);
  if (isClientLogin(name)) return { body: await clientLoginBody(name, context) };
  if (FRESH_CLIENT_READS.has(name)) return { body: { clientId: await newClient(context) } };
  switch (name) {
    case 'record.create':
      return { body: { type: 'client', fields: { name: clientName() } } };
    case 'onboarding.start':
      return { body: { clientId: await newClient(context), templateKey: 'standard' } };
    // #2642: a fresh client's record, read.
    case 'record.get':
      return { body: { recordId: await newClient(context) } };
    // #2642: a fresh client's record, its facts changed from the revision it was made at.
    case 'record.update':
      return {
        body: { recordId: await newClient(context), expectedRevision: 1, fields: { tier: 'Gold' } },
      };
    // #2644: a fresh client's contact, brought back, ended, and made main.
    case 'record.link':
      return { body: await clientContact(context, true) };
    case 'record.unlink':
    case 'record.set_main_contact':
      return { body: await clientContact(context, false) };
    // #2643: a fresh client's Xero contact pasted; one contact maps to one client, so each its own.
    case 'record.set_external_id':
      return {
        body: { recordId: await newClient(context), sourceSystem: 'xero', sourceId: randomUUID() },
      };
    case 'questionnaire.get':
    case 'questionnaire.handoff':
    case 'questionnaire.answer':
    case 'questionnaire.submit':
    case 'questionnaire.upgrade':
    case 'questionnaire.import':
    case 'voice_pack.get':
    case 'voice_pack.publish':
      return { body: await questionnaireBody(name, context) };
    case 'onboarding.step_result':
      return { body: await stepResultBody(context) };
    case 'onboarding.restart':
      return { body: await stopAt(context, await readyStep(context)) };
    default:
      return { body: await laterBody(name, context, target) };
  }
}
