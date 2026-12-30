// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's review of its voice pack (#2740, spec #2711): `voice_review.verdict` saves one
// sample's verdict and note, `voice_review.feedback` the overall feedback. `questionnaire:write`
// is asked of that client (party scope) by the envelope (`client-lookups.ts`), and the review is
// the client's own: a teammate may hold that key for uploads, so anyone with a role in the business
// is refused here, as an agent is at the door.
//
// The client is locked first, as a publish locks it. A save names the revision it was made on; one
// made on an older revision is refused VERSION_STALE with nothing written, and what is saved is
// read back by `voice_pack.get`: neither a refusal nor the applied detail carries a verdict, a note
// or feedback.

import {
  VOICE_FEEDBACK_FIELDS,
  VOICE_REVIEW_TEXT_LIMIT,
  VOICE_VERDICTS,
  holdPackClient,
  isReviewText,
  isUuid,
  isVoiceVerdict,
  savePackFeedback,
  saveSampleReview,
  type Session,
  type TenantQuery,
  type VoiceFeedbackText,
} from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import type { RequestOf } from './handler-types.ts';
import { invalid } from './operands.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { refuseCommand, refuseNotFound, type CommandRefusal } from './refusal.ts';

const TEXT = `as text of at most ${VOICE_REVIEW_TEXT_LIMIT} characters, empty for none.`;
const FIXES = {
  clientId: 'Send clientId as your client’s id.',
  packId: 'Send packId as voice_pack.get gave it.',
  sampleId: 'Send sampleId as the id of one of this pack’s samples.',
  verdict: `Send verdict as ${VOICE_VERDICTS.join(', ')}, or null for a note alone.`,
  expectedRevision:
    'Send expectedRevision as the revision voice_pack.get gave, or 0 for what was never saved.',
} as const;

const OWN_LOGIN = refuseCommand(
  'SCOPE_NOT_GRANTED',
  [],
  ['Only this client’s own login reviews its voice pack.'],
);

const MOST_REVISIONS = 2_000_000_000;

const isRevision = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MOST_REVISIONS;

interface Named {
  readonly clientId: string;
  readonly packId: string;
}

/** Whether the caller is a client's own login: no role in the business, and no credential. */
export const isClientLogin = (session: Session): boolean =>
  session.roleKey === null && session.credentialScope === undefined;

const no = (refusal: CommandRefusal) => ({ ok: false, refusal }) as const;

/** The client and pack a review names, the client locked, or why it may not be written. */
export async function heldReview(
  tx: TenantQuery,
  context: CommandContext,
  request: { readonly clientId: unknown; readonly packId: unknown },
): Promise<
  | { readonly ok: true; readonly named: Named }
  | { readonly ok: false; readonly refusal: CommandRefusal }
> {
  const { clientId, packId } = request;
  if (typeof clientId !== 'string') return no(invalid('clientId', FIXES.clientId));
  if (!isUuid(clientId)) return no(refuseNotFound(['clientId']));
  const client = clientId.toLowerCase();
  const held = await holdPackClient(tx, client);
  // Another business's client and an id naming nothing are answered alike, whoever asks.
  if (held?.code === 'NOT_FOUND') return no(held);
  if (!isClientLogin(context.session)) return no(OWN_LOGIN);
  if (held !== undefined) return no(held);
  if (!isUuid(packId)) return no(invalid('packId', FIXES.packId));
  return { ok: true, named: { clientId: client, packId: packId.toLowerCase() } };
}

export async function reviewSample(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'voice_review.verdict'>,
): Promise<HandlerOutcome> {
  const { sampleId, verdict, note, expectedRevision } = request;
  const review = await heldReview(tx, context, request);
  if (!review.ok) return refused(review.refusal);
  if (typeof sampleId !== 'string') return refused(invalid('sampleId', FIXES.sampleId));
  if (verdict !== null && !isVoiceVerdict(verdict))
    return refused(invalid('verdict', FIXES.verdict));
  if (!isReviewText(note)) return refused(invalid('note', `Send note ${TEXT}`));
  if (!isRevision(expectedRevision))
    return refused(invalid('expectedRevision', FIXES.expectedRevision));
  const saved = await saveSampleReview(tx, {
    ...review.named,
    sampleId,
    verdict,
    note,
    revision: expectedRevision,
    actorId: context.session.actorId,
    operationId: request.operationId,
  });
  if (!saved.ok) return refused(saved.refusal);
  return applied(review.named.clientId, null, {
    ...review.named,
    sampleId,
    revision: saved.revision,
  });
}

export async function reviewFeedback(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'voice_review.feedback'>,
): Promise<HandlerOutcome> {
  const review = await heldReview(tx, context, request);
  if (!review.ok) return refused(review.refusal);
  const wrong = VOICE_FEEDBACK_FIELDS.find((field) => !isReviewText(request[field]));
  if (wrong !== undefined) return refused(invalid(wrong, `Send ${wrong} ${TEXT}`));
  if (!isRevision(request.expectedRevision))
    return refused(invalid('expectedRevision', FIXES.expectedRevision));
  const { whatWorks, whatToChange, otherNotes } = request as unknown as VoiceFeedbackText;
  const saved = await savePackFeedback(tx, {
    ...review.named,
    whatWorks,
    whatToChange,
    otherNotes,
    revision: request.expectedRevision,
    actorId: context.session.actorId,
    operationId: request.operationId,
  });
  if (!saved.ok) return refused(saved.refusal);
  return applied(review.named.clientId, null, { ...review.named, revision: saved.revision });
}
