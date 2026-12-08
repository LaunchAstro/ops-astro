// SPDX-License-Identifier: AGPL-3.0-only
//
// The media upload commands' positive bodies for the role-case matrix (#2123), answered from
// `role-case-setup.ts`'s `tableBody`: the admin starts an upload on a fresh task it put under a
// client of its own, and the parts ask, the completion and the abandon each name an upload
// started that way, every part of it sent to the acceptance world's store stand-in first for the
// completion.

import { randomUUID } from 'node:crypto';
import { mediaObjectKey } from '../../packages/core-records/src/index.ts';
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import type { CommandName } from '../../packages/core-wire/src/surface.ts';
import { BODY } from '../review/media-command-world.ts';
import { renderOf } from '../review/media-world.ts';
import { MEDIA_STORE } from './media-envelope.ts';
import type { BodyContext, Prepared } from './role-case-bodies.ts';
import type { Caller } from './cast.ts';
import { madeClient } from './role-case-access-bodies.ts';

export const MEDIA_NAMES: ReadonlySet<string> = new Set([
  'media.upload_start',
  'media.upload_parts',
  'media.upload_complete',
  'media.upload_abandon',
]);

/** A start's declaration with nothing behind it, for the identifier proofs. */
export const UPLOAD: Readonly<Record<string, unknown>> = { ...renderOf(BODY) };

type Detail = Readonly<Record<string, unknown>>;

const detailOf = (answer: { readonly body: Readonly<Record<string, unknown>> }): Detail =>
  answer.body['detail'] as Detail;

/** A fresh task the admin put under a client of its own, as a review's task is. */
async function clientTask(context: BodyContext): Promise<string> {
  const task = await context.freshTask('a task a media upload is started on');
  const set = await context.asPerson('task.set_party', {
    recordId: task.id,
    expectedRevision: task.revision,
    fields: { client: await madeClient(context) },
  });
  if (set.code !== 'ok') throw new Error(`matrix: task.set_party refused ${set.code}`);
  return task.id;
}

/** An upload the admin started on a client's fresh task, with every part sent when `sent`. */
async function startedUpload(context: BodyContext, sent: boolean): Promise<string> {
  const started = await context.asPerson('media.upload_start', {
    taskId: await clientTask(context),
    ...renderOf(BODY),
  });
  if (started.code !== 'ok') throw new Error(`matrix: media.upload_start refused ${started.code}`);
  const assetId = String(detailOf(started)['assetId']);
  if (!sent) return assetId;
  const want = Number(detailOf(started)['partCount']);
  const parts = await context.asPerson('media.upload_parts', { assetId, want });
  if (parts.code !== 'ok') throw new Error(`matrix: media.upload_parts refused ${parts.code}`);
  for (const part of detailOf(parts)['signed'] as readonly { partNumber: number; url: string }[]) {
    const from = (part.partNumber - 1) * MEDIA_STORE.partBytes;
    MEDIA_STORE.send('PUT', part.url, BODY.subarray(from, from + MEDIA_STORE.partBytes));
  }
  return assetId;
}

export async function mediaPositiveBody(
  name: CommandName,
  context: BodyContext,
): Promise<Prepared> {
  if (name === 'media.upload_start') {
    return { body: { taskId: await clientTask(context), ...renderOf(BODY) } };
  }
  const assetId = await startedUpload(context, name === 'media.upload_complete');
  return { body: name === 'media.upload_parts' ? { assetId, want: 1 } : { assetId } };
}

/** A started upload of `business`'s on its media review, for a foreign identifier. */
export async function seedForeignAsset(
  admin: Pick<AdminConnection, 'execute'>,
  business: string,
  reviewId: string,
  by: Pick<Caller, 'actorId' | 'personId'>,
): Promise<string> {
  const assetId = randomUUID();
  const revisionId = randomUUID();
  await admin.execute(
    `insert into public.review_media_assets
       (business_id, id, review_id, planned_revision_id, kind, declared_type, declared_bytes,
        declared_codec, declared_digest, object_key, upload_id, created_by_actor_id,
        created_by_person_id)
     values ($1, $2, $3, $4, 'video', 'video/mp4', 1, 'avc1', $5, $6, $7, $8, $9)`,
    [
      business,
      assetId,
      reviewId,
      revisionId,
      `sha256:${'0'.repeat(64)}`,
      mediaObjectKey(business, reviewId, revisionId, assetId),
      randomUUID(),
      by.actorId,
      by.personId,
    ],
  );
  return assetId;
}
