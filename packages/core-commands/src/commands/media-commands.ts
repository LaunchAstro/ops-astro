// SPDX-License-Identifier: AGPL-3.0-only
//
// The media upload commands (U89, #2123) on part A's records (`media.ts`, `media-uploads.ts`):
// `media.upload_start`, `media.upload_parts`, `media.upload_complete` and `media.upload_abandon`,
// each `review:write` at the review's holder, a person's alone (agent reach is #2774).
//
// A store effect (an upload opened, a part signed, an upload completed or aborted, an object
// removed) is never undone by a rollback. So each command's authority is judged under the
// records' own locks and before the store is asked anything (`judgeAt`): the writer's grant at
// the holder read under those locks, its grants held `for share` and the business's chain lock
// taken (`standsAfterWaits`), then the envelope's own commit judgement (`standsNow`: the sign-in
// with its ending keys held to commit, the credential, the grant the door asked). After that a
// revocation or a sign-out waits for this commit; the commit asks again all the same. A start is
// also counted against the media upload limits there (`mediaUploadOver`), under that chain lock,
// so bursts from every serving process are counted one after the other.
//
// With no media store set up (`deploymentMediaStore`), every command answers `MEDIA_STORE_OFF`
// once its operands are checked, before any media read or write. Refusals carry fixed text only.

import {
  abandonMediaUpload,
  completeMediaUpload,
  DATABASE_STORAGE,
  isUuid,
  MEDIA_KINDS,
  mediaUploadLimits,
  mediaUploadOver,
  mediaUploadParts,
  MOST_PARTS_SIGNED,
  REVIEW_COLLECTION,
  startMediaUpload,
  subjectsOf,
} from '../../../core-records/src/index.ts';
import type {
  Covering,
  DeclaredAsset,
  MediaRefusal,
  ObjectTransfers,
  Review,
  ReviewWriter,
  TenantQuery,
} from '../../../core-records/src/index.ts';
import { deploymentMediaStore, type CommandContext } from './context.ts';
import type { CommandRequest } from './requests.ts';
import { refuseCommand, type CommandRefusal } from './refusal.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { endedRefusal, standsAfterWaits } from './live-correction-standing.ts';
import { HOLDER_WORDS, REFUSALS, STORE_OFF } from './media-refusals.ts';

type Of<K extends CommandRequest['command']> = CommandRequest & { readonly command: K };

const TYPE = /^[a-z]+\/[0-9a-z.+-]{1,100}$/u;
const CODEC = /^[0-9A-Za-z.]{1,64}$/u;
const DIGEST = /^sha256:[0-9a-f]{64}$/u;

const invalid = (names: readonly string[], fix: string): HandlerOutcome =>
  refused(refuseCommand('FIELD_VALUE_INVALID', [...names], [fix]));

/** Who writes, and the `review:write` they stand on at the review's holder. */
const actingOf = ({ session }: CommandContext) => ({
  covering: {
    subjects: subjectsOf(session),
    collection: REVIEW_COLLECTION,
    action: 'write',
  } satisfies Covering as Covering,
  writer: {
    actorId: session.actorId,
    personId: session.personId,
    delegationId: null,
  } satisfies ReviewWriter as ReviewWriter,
});

/**
 * The judgement before the store: asked of the review the records locked, at the holder read
 * under those locks. A start of `byteCount` is counted against the upload limits as well.
 */
const judgeAt =
  (tx: TenantQuery, context: CommandContext, startBytes?: number) =>
  async (review: Review): Promise<CommandRefusal | undefined> => {
    const { covering, writer } = actingOf(context);
    if (review.id !== '') return undefined;
    const stood = await standsAfterWaits(tx, { covering, partyId: review.partyId });
    if (stood !== 'stands') return endedRefusal(stood, false);
    const ended = await context.standsNow?.();
    if (ended !== undefined) return ended;
    if (startBytes !== -1) return undefined;
    const limits = mediaUploadLimits();
    const over = await mediaUploadOver(tx, writer, startBytes, limits);
    if (over === undefined) return undefined;
    return refuseCommand(
      'QUOTA_EXCEEDED',
      ['mediaUploads', over.holder],
      [
        `Too many media uploads started for this ${HOLDER_WORDS[over.holder]}; send again in ${String(over.waitSeconds)} seconds.`,
      ],
    );
  };

/** A records answer as the command's: the judge's refusal, a records refusal, or the work. */
function outcomeOf<T extends object>(
  answer: T | MediaRefusal | { readonly judged: CommandRefusal },
  done: (work: T) => HandlerOutcome,
): HandlerOutcome {
  if ('judged' in answer) return refused(answer.judged);
  if ('code' in answer && typeof answer.code === 'string' && answer.code in REFUSALS)
    return refused(REFUSALS[answer.code as MediaRefusal['code']]);
  return done(answer as T);
}

/** The deployment's store, or the refusal for an installation with none. */
const storeOr = (): ObjectTransfers | CommandRefusal =>
  deploymentMediaStore() ?? (STORE_OFF && DATABASE_STORAGE);

const isStore = (value: ObjectTransfers | CommandRefusal): value is ObjectTransfers =>
  'partBytes' in value;

/** The start's declaration, checked by value, or the names it got wrong. */
function declaredOf(request: Of<'media.upload_start'>): DeclaredAsset | readonly string[] {
  const { kind, type, byteCount, codec, digest } = request;
  const wrong = [
    ...((MEDIA_KINDS as readonly unknown[]).includes(kind) ? [] : ['kind']),
    ...(typeof type === 'string' && TYPE.test(type) ? [] : ['type']),
    ...(Number.isSafeInteger(byteCount) && (byteCount as number) >= 1 ? [] : ['byteCount']),
    ...(codec === null || (typeof codec === 'string' && CODEC.test(codec)) ? [] : ['codec']),
    ...(typeof digest === 'string' && DIGEST.test(digest) ? [] : ['digest']),
  ];
  if (wrong.length > 0) return wrong;
  return {
    kind: kind as DeclaredAsset['kind'],
    type: type as string,
    byteCount: byteCount as number,
    codec: codec as string | null,
    digest: digest as string,
  };
}

export async function startUpload(
  tx: TenantQuery,
  context: CommandContext,
  request: Of<'media.upload_start'>,
): Promise<HandlerOutcome> {
  const declared = declaredOf(request);
  const wrong = [
    ...(isUuid(request.taskId) ? [] : ['taskId']),
    ...('kind' in declared ? [] : declared),
  ];
  if (wrong.length > 0 || !('kind' in declared)) {
    return invalid(
      wrong,
      'Send taskId as an identifier; kind as video, audio, image or pdf; type as a media type; byteCount as a whole number of bytes; codec as its RFC 6381 name or null; digest as sha256: and 64 lower-case hex digits.',
    );
  }
  const store = storeOr();
  if (!isStore(store)) return refused(store);
  const started = await startMediaUpload(
    tx,
    {
      taskId: (request.taskId as string).toLowerCase(),
      declared,
      writer: actingOf(context).writer,
    },
    store,
    judgeAt(tx, context, declared.byteCount),
  );
  return outcomeOf(started, (upload) =>
    applied(upload.reviewId, null, {
      reviewId: upload.reviewId,
      assetId: upload.assetId,
      partCount: upload.partCount,
      partBytes: store.partBytes,
    }),
  );
}

/** An asset id checked: a malformed one names nothing, as a fabricated one. */
function assetIdOf(value: unknown): string | HandlerOutcome {
  if (typeof value !== 'string') return invalid(['assetId'], 'Send assetId as an identifier.');
  return isUuid(value) ? value.toLowerCase() : refused(REFUSALS.NOT_FOUND);
}

export async function uploadParts(
  tx: TenantQuery,
  context: CommandContext,
  request: Of<'media.upload_parts'>,
): Promise<HandlerOutcome> {
  const assetId = assetIdOf(request.assetId);
  if (typeof assetId !== 'string') return assetId;
  const { want } = request;
  if (!Number.isSafeInteger(want) || (want as number) < 1 || (want as number) > MOST_PARTS_SIGNED)
    return invalid(['want'], `Send want as a whole number from 1 to ${String(MOST_PARTS_SIGNED)}.`);
  const store = storeOr();
  if (!isStore(store)) return refused(store);
  const answered = await mediaUploadParts(
    tx,
    { assetId, covering: actingOf(context).covering, want: want as number },
    store,
    judgeAt(tx, context),
  );
  return outcomeOf(answered, ({ held, signed }) => applied(null, null, { assetId, held, signed }));
}

export async function completeUpload(
  tx: TenantQuery,
  context: CommandContext,
  request: Of<'media.upload_complete'>,
): Promise<HandlerOutcome> {
  const assetId = assetIdOf(request.assetId);
  if (typeof assetId !== 'string') return assetId;
  const store = storeOr();
  if (!isStore(store)) return refused(store);
  const { covering, writer } = actingOf(context);
  const done = await completeMediaUpload(
    tx,
    { assetId, covering, writer },
    store,
    judgeAt(tx, context),
  );
  return outcomeOf(done, (revision) =>
    applied(revision.reviewId, null, {
      reviewId: revision.reviewId,
      assetId,
      revisionId: revision.revisionId,
      number: revision.number,
      digest: revision.digest,
      admission:
        revision.admission.verdict === 'refused'
          ? { verdict: 'refused', refusal: revision.admission.refusal }
          : { verdict: 'quarantined' },
    }),
  );
}

export async function abandonUpload(
  tx: TenantQuery,
  context: CommandContext,
  request: Of<'media.upload_abandon'>,
): Promise<HandlerOutcome> {
  const assetId = assetIdOf(request.assetId);
  if (typeof assetId !== 'string') return assetId;
  const store = storeOr();
  if (!isStore(store)) return refused(store);
  const done = await abandonMediaUpload(
    tx,
    { assetId, covering: actingOf(context).covering },
    store,
    judgeAt(tx, context),
  );
  return outcomeOf(done, ({ reviewId }) => applied(reviewId, null, { reviewId, assetId }));
}
