// SPDX-License-Identifier: AGPL-3.0-only
//
// `questionnaire.import`: one space of the voice app's export copied onto its Ops Astro client,
// a dry run unless `apply` is true (docs/local/API.md, "The voice app's export"). The command
// line's `--file` sends each space of the file as one of these, each in its own transaction.
// `questionnaire:manage` is asked business-wide at the door, so only the owner and
// administrators copy, never a teammate without it, a client person or an agent. The space's
// shape is checked here; the client, its answers and the copy are the store's
// (`core-records/src/voice/import-store.ts`). The applied detail names the client, the space
// and the counts, never an answer, a question or a note. A call sent with the space's other
// sections (`roadmap`, `consents`) and no answers copies those instead
// (`questionnaire-import-sections.ts`).

import {
  isUuid,
  importVoiceSpace,
  type TenantQuery,
  type VoiceUnmapped,
} from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { invalid } from './operands.ts';
import { refuseNotFound } from './refusal.ts';
import type { RequestOf } from './handler-types.ts';
import { carriesSections, importQuestionnaireSections } from './questionnaire-import-sections.ts';

const FIXES = {
  clientId: 'Send clientId as the Ops Astro client’s id from client.list.',
  spaceCode:
    'Send spaceCode as the voice app’s space code: letters, digits, dot, dash or underscore.',
  version: 'Send version as the space’s voice questionnaire version, such as voice-2026-10-22-v5.',
  answers:
    'Send answers as an object keyed by question code; send at least one answer or unmapped answer.',
  unmapped: 'Send unmapped as a list of { code, question, answer } texts, at most 500.',
  submittedAt: 'Send submittedAt as the voice app’s latest submission time in ISO 8601, or null.',
  referenceCount: 'Send referenceCount as the space’s count of reference files, a whole number.',
  apply: 'Send apply as true to copy, or leave it out for a dry run that writes no client data.',
} as const;

const SPACE_CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;
const VOICE_VERSION = /^voice-\d{4}-\d{2}-\d{2}-v\d{1,3}$/u;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/u;
const MAX_UNMAPPED = 500;
const MAX_TEXT = 20_000;

const isText = (value: unknown, most: number): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= most &&
  !value.includes('\u0000') &&
  !/[\uD800-\uDFFF]/u.test(value);

/** The unmapped list as sent, or undefined when it is not a list of three texts each. */
function unmappedOf(value: unknown): readonly VoiceUnmapped[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_UNMAPPED) return undefined;
  const kept: VoiceUnmapped[] = [];
  for (const one of Array.from(value as unknown[])) {
    if (typeof one !== 'object' || one === null || Array.isArray(one)) return undefined;
    const { code, question, answer, ...extra } = one as Record<string, unknown>;
    if (Object.keys(extra).length > 0) return undefined;
    if (!isText(code, 200) || !isText(question, MAX_TEXT) || !isText(answer, MAX_TEXT))
      return undefined;
    kept.push({ code, question, answer });
  }
  return kept;
}

/** The voice app's submission time: a real instant, not after now; null for none. */
function instantOf(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || !ISO_INSTANT.test(value)) return undefined;
  const at = Date.parse(value);
  return Number.isFinite(at) && at <= Date.now() ? new Date(at).toISOString() : undefined;
}

interface Space {
  readonly clientId: string;
  readonly spaceCode: string;
  readonly version: string;
  readonly answers: Readonly<Record<string, unknown>>;
  readonly unmapped: readonly VoiceUnmapped[];
  readonly submittedAt: string | null;
  readonly referenceCount: number;
  readonly apply: boolean;
}

/** The space as sent, its shape checked field by field, or the first field's refusal. */
function spaceOf(request: RequestOf<'questionnaire.import'>): Space | HandlerOutcome {
  const { clientId, spaceCode, version, answers, referenceCount, apply } = request;
  if (typeof clientId !== 'string') return refused(invalid('clientId', FIXES.clientId));
  if (!isUuid(clientId)) return refused(refuseNotFound(['clientId']));
  if (typeof spaceCode !== 'string' || !SPACE_CODE.test(spaceCode))
    return refused(invalid('spaceCode', FIXES.spaceCode));
  if (typeof version !== 'string' || !VOICE_VERSION.test(version))
    return refused(invalid('version', FIXES.version));
  if (typeof answers !== 'object' || answers === null || Array.isArray(answers))
    return refused(invalid('answers', FIXES.answers));
  const unmapped = unmappedOf(request.unmapped);
  if (unmapped === undefined) return refused(invalid('unmapped', FIXES.unmapped));
  if (Object.keys(answers).length === 0 && unmapped.length === 0)
    return refused(invalid('answers', FIXES.answers));
  const submittedAt = instantOf(request.submittedAt);
  if (submittedAt === undefined) return refused(invalid('submittedAt', FIXES.submittedAt));
  if (
    typeof referenceCount !== 'number' ||
    !Number.isSafeInteger(referenceCount) ||
    referenceCount < 0
  )
    return refused(invalid('referenceCount', FIXES.referenceCount));
  if (apply !== undefined && typeof apply !== 'boolean')
    return refused(invalid('apply', FIXES.apply));
  return {
    clientId: clientId.toLowerCase(),
    spaceCode,
    version,
    answers: answers as Readonly<Record<string, unknown>>,
    unmapped,
    submittedAt,
    referenceCount,
    apply: apply === true,
  };
}

export async function importQuestionnaire(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'questionnaire.import'>,
): Promise<HandlerOutcome> {
  if (carriesSections(request)) return await importQuestionnaireSections(tx, context, request);
  const space = spaceOf(request);
  if (!('spaceCode' in space)) return space;
  const copied = await importVoiceSpace(tx, {
    clientId: space.clientId,
    answers: space.answers,
    unmapped: space.unmapped,
    submittedAt: space.submittedAt,
    apply: space.apply,
    actorId: context.session.actorId,
    operationId: request.operationId,
  });
  if (!copied.ok) return refused(copied.refusal);
  return applied(copied.recordId, copied.revision, {
    clientId: space.clientId,
    spaceCode: space.spaceCode,
    version: space.version,
    applied: space.apply,
    answers: copied.answers,
    unmapped: copied.unmapped,
    submission: copied.submission,
    referenceCount: space.referenceCount,
  });
}
