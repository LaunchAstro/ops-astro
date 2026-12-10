// SPDX-License-Identifier: AGPL-3.0-only
//
// `questionnaire.import` sent with the voice app's other sections for one client: the
// standalone Scaling Roadmap, website answers and the client's consent receipts (docs/local/API.md,
// "The voice app's export"). Such a call carries no brand voice answers: the command line sends
// a space's brand voice answers first, then its sections, each call in its own transaction. A
// dry run writes no brand voice answers, so its sections call names the questions they fill
// (`brandVoiceCodes`), and its counts are the apply's. The
// sections' shape is checked here; the client, the answers' checks and the copy are the store's
// (`core-records/src/voice/import-sections-store.ts`). The applied detail names the client, the
// space and the counts, never an answer or a receipt's text.

import {
  ROADMAP_VERSION,
  importVoiceSections,
  isUuid,
  type TenantQuery,
  type VoiceConsentReceipt,
} from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { invalid } from './operands.ts';
import { refuseNotFound } from './refusal.ts';
import type { RequestOf } from './handler-types.ts';

const FIXES = {
  clientId: 'Send clientId as the Ops Astro client’s id from client.list.',
  spaceCode:
    'Send spaceCode as the voice app’s space code: letters, digits, dot, dash or underscore.',
  roadmap: `Send roadmap as { version: "${ROADMAP_VERSION}", answers } with answers keyed by question source id.`,
  consents:
    'Send consents as a list of the voice app’s consent receipts, each with its fields as the format names them, at most 100.',
  both: 'Send a space’s brand voice answers and its sections in two calls, the answers first.',
  apply: 'Send apply as true to copy, or leave it out for a dry run that writes no client data.',
  brandVoiceCodes:
    'Send brandVoiceCodes on a dry run only, as the question codes the space’s brand voice answers fill, at most 500.',
} as const;

const SPACE_CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const MAX_CONSENTS = 100;
const MAX_ROADMAP = 100;
const MAX_REVISION = 2_147_483_647;
const QUESTION_CODE = /^[a-z][a-z0-9_]{0,62}$/u;
const MAX_CODES = 500;

const isText = (value: unknown, most: number): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= most &&
  !value.includes('\u0000') &&
  !/[\uD800-\uDFFF]/u.test(value);

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A real instant, not after now, as ISO 8601 in UTC; undefined for anything else. */
function instantOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || !ISO_INSTANT.test(value)) return undefined;
  const at = Date.parse(value);
  return Number.isFinite(at) && at <= Date.now() ? new Date(at).toISOString() : undefined;
}

/** The roadmap's answers keyed by source id, or undefined when its shape is wrong. */
function roadmapOf(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (!isObject(value)) return undefined;
  const { version, answers, ...extra } = value;
  if (Object.keys(extra).length > 0 || version !== ROADMAP_VERSION || !isObject(answers))
    return undefined;
  const ids = Object.keys(answers);
  return ids.length > 0 && ids.length <= MAX_ROADMAP && ids.every((id) => isText(id, 200))
    ? answers
    : undefined;
}

const RECEIPT_TEXTS = [
  'noticeVersion',
  'privacyVersion',
  'privacySourceUrl',
  'termsSourceUrl',
  'termsPolicyId',
] as const;
const RECEIPT_FLAGS = ['termsAgreed', 'privacyAcknowledged', 'allowExternalAi'] as const;
const RECEIPT_DIGESTS = ['privacySourceSha256', 'termsSnapshotSha256'] as const;
const RECEIPT_FIELDS = new Set<string>([
  'revision',
  'acceptedAt',
  'recordedAt',
  ...RECEIPT_TEXTS,
  ...RECEIPT_FLAGS,
  ...RECEIPT_DIGESTS,
]);

/** One receipt with every field the format names and no other, or undefined. */
function receiptOf(value: unknown): VoiceConsentReceipt | undefined {
  if (!isObject(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length !== RECEIPT_FIELDS.size || !keys.every((key) => RECEIPT_FIELDS.has(key)))
    return undefined;
  const { revision } = value;
  if (typeof revision !== 'number' || !Number.isInteger(revision)) return undefined;
  if (revision < 1 || revision > MAX_REVISION) return undefined;
  if (!RECEIPT_TEXTS.every((key) => isText(value[key], 500))) return undefined;
  if (!RECEIPT_FLAGS.every((key) => typeof value[key] === 'boolean')) return undefined;
  if (!RECEIPT_DIGESTS.every((key) => typeof value[key] === 'string' && SHA256.test(value[key])))
    return undefined;
  const acceptedAt = instantOf(value['acceptedAt']);
  const recordedAt = instantOf(value['recordedAt']);
  if (acceptedAt === undefined || recordedAt === undefined) return undefined;
  return { ...(value as unknown as VoiceConsentReceipt), acceptedAt, recordedAt };
}

/** The receipts, each once by revision, or undefined when any is malformed. */
function consentsOf(value: unknown): readonly VoiceConsentReceipt[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_CONSENTS) return undefined;
  const receipts: VoiceConsentReceipt[] = [];
  for (const one of Array.from(value as unknown[])) {
    const receipt = receiptOf(one);
    if (receipt === undefined) return undefined;
    if (receipts.some((kept) => kept.revision === receipt.revision)) return undefined;
    receipts.push(receipt);
  }
  return receipts;
}

/**
 * A dry run's codes of the questions the space's brand voice answers fill, which its apply
 * writes before the sections; none when absent. Undefined on an apply, which follows the brand
 * voice answers already written, or when they are not a list of question codes.
 */
function answeredFirstOf(value: unknown, apply: boolean): ReadonlySet<string> | undefined {
  if (value === undefined) return new Set();
  if (apply || !Array.isArray(value) || value.length > MAX_CODES) return undefined;
  const codes = Array.from(value as unknown[]);
  return codes.every((code) => typeof code === 'string' && QUESTION_CODE.test(code))
    ? new Set(codes as string[])
    : undefined;
}

/** True when the call carries the voice app's other sections rather than brand voice answers. */
export const carriesSections = (request: RequestOf<'questionnaire.import'>): boolean =>
  request.website !== undefined ||
  request.roadmap !== undefined ||
  request.consents !== undefined ||
  request.brandVoiceCodes !== undefined;

/** One client's roadmap answers and consent receipts copied, or checked only without `apply`. */
export async function importQuestionnaireSections(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'questionnaire.import'>,
): Promise<HandlerOutcome> {
  const { clientId, spaceCode, apply } = request;
  if (typeof clientId !== 'string') return refused(invalid('clientId', FIXES.clientId));
  if (!isUuid(clientId)) return refused(refuseNotFound(['clientId']));
  if (typeof spaceCode !== 'string' || !SPACE_CODE.test(spaceCode))
    return refused(invalid('spaceCode', FIXES.spaceCode));
  for (const field of [
    'answers',
    'unmapped',
    'version',
    'submittedAt',
    'referenceCount',
  ] as const) {
    if (request[field] !== undefined) return refused(invalid(field, FIXES.both));
  }
  const roadmap = request.roadmap === undefined ? undefined : roadmapOf(request.roadmap);
  if (request.roadmap !== undefined && roadmap === undefined)
    return refused(invalid('roadmap', FIXES.roadmap));
  const consents = consentsOf(request.consents);
  if (consents === undefined) return refused(invalid('consents', FIXES.consents));
  if (apply !== undefined && typeof apply !== 'boolean')
    return refused(invalid('apply', FIXES.apply));
  const answeredFirst = answeredFirstOf(request.brandVoiceCodes, apply === true);
  if (answeredFirst === undefined)
    return refused(invalid('brandVoiceCodes', FIXES.brandVoiceCodes));
  const copied = await importVoiceSections(tx, {
    clientId: clientId.toLowerCase(),
    roadmap,
    consents,
    website: request.website,
    answeredFirst,
    apply: apply === true,
    actorId: context.session.actorId,
    operationId: request.operationId,
  });
  if (!copied.ok) return refused(copied.refusal);
  return applied(copied.recordId, copied.revision, {
    clientId: clientId.toLowerCase(),
    spaceCode,
    applied: apply === true,
    roadmap: copied.roadmap,
    consents: copied.consents,
    ...(copied.website === undefined ? {} : { website: copied.website }),
  });
}
