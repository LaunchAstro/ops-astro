// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's review of its voice pack (#2740, #4209, spec #2711): `voice_review.verdict` saves one
// sample's verdict and note, `voice_review.feedback` the overall feedback. `questionnaire:write`
// is asked of that client (party scope) by the envelope (`client-lookups.ts`), and the review is
// the client's own: a teammate may hold that key for uploads, so anyone with a role in the business
// is refused here, as an agent is at the door. So are its two ends: `voice_review.request_refinement`
// asks for a refined round and `voice_review.finish` finishes the review. `voice_pack.mark_ready`
// is the team's finish, under `questionnaire:manage` at that client, and `voice_pack.portrait` (#4210)
// the portrait the team writes after it, under the same key.
//
// The client is locked first, as a publish locks it. A save names the revision it was made on; one
// made on an older revision is refused VERSION_STALE with nothing written, and what is saved is
// read back by `voice_pack.get`: neither a refusal nor the applied detail carries a verdict, a note
// or feedback.

import {
  VOICE_FEEDBACK_FIELDS,
  VOICE_REVIEW_TEXT_LIMIT,
  VOICE_VERDICTS,
  finishReview,
  holdPackClient,
  isReviewText,
  isUuid,
  isVoiceVerdict,
  requestRefinement,
  savePackFeedback,
  saveSampleReview,
  writePortrait,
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

type Held =
  | { readonly ok: true; readonly named: Named }
  | { readonly ok: false; readonly refusal: CommandRefusal };

const no = (refusal: CommandRefusal) => ({ ok: false, refusal }) as const;

/**
 * The client and pack a request names, the client locked, or why nothing may be written. `own` is
 * the caller where the write is the client's own login's alone.
 */
async function heldPack(
  tx: TenantQuery,
  request: { readonly clientId: unknown; readonly packId: unknown },
  own?: Session,
): Promise<Held> {
  const { clientId, packId } = request;
  if (typeof clientId !== 'string') return no(invalid('clientId', FIXES.clientId));
  if (!isUuid(clientId)) return no(refuseNotFound(['clientId']));
  const client = clientId.toLowerCase();
  const held = await holdPackClient(tx, client);
  // Another business's client and an id naming nothing are answered alike, whoever asks.
  if (held?.code === 'NOT_FOUND') return no(held);
  if (own !== undefined && !isClientLogin(own)) return no(OWN_LOGIN);
  if (held !== undefined) return no(held);
  if (!isUuid(packId)) return no(invalid('packId', FIXES.packId));
  return { ok: true, named: { clientId: client, packId: packId.toLowerCase() } };
}

/** The same for a review, which is the client's own login's alone. */
const heldReview = async (
  tx: TenantQuery,
  context: CommandContext,
  request: Parameters<typeof heldPack>[1],
): Promise<Held> => await heldPack(tx, request, context.session);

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

const actOf = (context: CommandContext, named: Named, operationId: string) => ({
  ...named,
  actorId: context.session.actorId,
  operationId,
});

export async function askRefinement(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'voice_review.request_refinement'>,
): Promise<HandlerOutcome> {
  const review = await heldReview(tx, context, request);
  if (!review.ok) return refused(review.refusal);
  const asked = await requestRefinement(tx, actOf(context, review.named, request.operationId));
  if (!asked.ok) return refused(asked.refusal);
  return applied(review.named.clientId, null, { ...review.named });
}

/** The review finished: by the client's own login, or by the team as `voice_pack.mark_ready`. */
export async function finishPack(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'voice_review.finish' | 'voice_pack.mark_ready'>,
): Promise<HandlerOutcome> {
  const by = request.command === 'voice_review.finish' ? 'client' : 'team';
  const held =
    by === 'client' ? await heldReview(tx, context, request) : await heldPack(tx, request);
  if (!held.ok) return refused(held.refusal);
  const done = await finishReview(tx, { ...actOf(context, held.named, request.operationId), by });
  if (!done.ok) return refused(done.refusal);
  return applied(held.named.clientId, null, { ...held.named });
}

/** A finished pack's portrait, written by the team; the answer and a refusal quote none of it. */
export async function portrayPack(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'voice_pack.portrait'>,
): Promise<HandlerOutcome> {
  const held = await heldPack(tx, request);
  if (!held.ok) return refused(held.refusal);
  const written = await writePortrait(tx, {
    ...actOf(context, held.named, request.operationId),
    body: request.portrait,
  });
  if (!written.ok) return refused(written.refusal);
  return applied(held.named.clientId, null, { ...held.named });
}
