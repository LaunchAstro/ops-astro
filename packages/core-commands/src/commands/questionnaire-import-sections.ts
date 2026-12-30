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
  pastInstantOf,
  type TenantQuery,
  type VoiceConsentReceipt,
} from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { invalid } from './operands.ts';
import { isCommandRefusal, refuseNotFound, type CommandRefusal } from './refusal.ts';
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

/** A receipt's field judged, and what it must be, in words that quote nothing sent. */
interface ReceiptField {
  readonly takes: (value: unknown) => boolean;
  readonly must: string;
}

const REVISION: ReceiptField = {
  takes: (value) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_REVISION,
  must: `be a whole number from 1 to ${MAX_REVISION}`,
};
const TEXT: ReceiptField = {
  takes: (value) => isText(value, 500),
  must: 'be text of 1 to 500 characters',
};
const FLAG: ReceiptField = {
  takes: (value) => typeof value === 'boolean',
  must: 'be true or false',
};
const DIGEST: ReceiptField = {
  takes: (value) => typeof value === 'string' && SHA256.test(value),
  must: 'be a SHA-256 digest: 64 characters, 0 to 9 and a to f',
};
const INSTANT: ReceiptField = {
  takes: (value) => pastInstantOf(value) !== undefined,
  must: 'be a real date and time with its zone, no later than now',
};

/** Every field the format names, in its order. */
const RECEIPT_FIELDS: ReadonlyMap<string, ReceiptField> = new Map(
  Object.entries({
    revision: REVISION,
    noticeVersion: TEXT,
    termsAgreed: FLAG,
    privacyAcknowledged: FLAG,
    allowExternalAi: FLAG,
    acceptedAt: INSTANT,
    recordedAt: INSTANT,
    privacyVersion: TEXT,
    privacySourceUrl: TEXT,
    privacySourceSha256: DIGEST,
    termsSourceUrl: TEXT,
    termsPolicyId: TEXT,
    termsSnapshotSha256: DIGEST,
  } satisfies Record<keyof VoiceConsentReceipt, ReceiptField>),
);

/**
 * What is wrong with one receipt: the operand named, and the receipt with the reason. The
 * receipt goes by its revision, or by its place in the list when its revision is what is wrong.
 * A field the format does not name is said to be there, never by its name, which is the caller's.
 */
function receiptFault(value: unknown, place: number): CommandRefusal | undefined {
  const byPlace = `The consent receipt at place ${place} in the list`;
  if (!isObject(value)) return invalid('consents', `${byPlace} must be an object.`);
  const { revision } = value;
  const named = REVISION.takes(revision)
    ? `The consent receipt with revision ${String(revision)}`
    : byPlace;
  for (const [field, { takes, must }] of RECEIPT_FIELDS) {
    if (!Object.hasOwn(value, field))
      return invalid(`consents.${field}`, `${named} has no ${field}: it must ${must}.`);
    if (!takes(value[field]))
      return invalid(`consents.${field}`, `${named} has a wrong ${field}: it must ${must}.`);
  }
  return Object.keys(value).length > RECEIPT_FIELDS.size
    ? invalid('consents', `${named} has a field the format does not name. Leave it out.`)
    : undefined;
}

/** A receipt that passed, its two instants as the database keeps them. */
const keptReceipt = (receipt: VoiceConsentReceipt): VoiceConsentReceipt => ({
  ...receipt,
  acceptedAt: pastInstantOf(receipt.acceptedAt)?.toISOString() ?? receipt.acceptedAt,
  recordedAt: pastInstantOf(receipt.recordedAt)?.toISOString() ?? receipt.recordedAt,
});

/** The receipts, each once by revision, or the refusal naming the first that is wrong. */
function consentsOf(value: unknown): readonly VoiceConsentReceipt[] | CommandRefusal {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_CONSENTS)
    return invalid('consents', FIXES.consents);
  const receipts = new Map<number, VoiceConsentReceipt>();
  for (const [at, one] of Array.from(value as unknown[]).entries()) {
    const fault = receiptFault(one, at + 1);
    if (fault !== undefined) return fault;
    const receipt = one as VoiceConsentReceipt;
    if (receipts.has(receipt.revision))
      return invalid(
        'consents.revision',
        `The consent receipt with revision ${receipt.revision} is in the list more than once. Send each revision once.`,
      );
    receipts.set(receipt.revision, keptReceipt(receipt));
  }
  return [...receipts.values()];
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
  if (isCommandRefusal(consents)) return refused(consents);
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
