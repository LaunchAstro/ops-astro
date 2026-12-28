// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #2123 recovery: an upload the store completed or aborted without its row kept is refused UPLOAD_GONE on completion, then abandoned, its object removed and an absent key counted removed.
//
// #2123 (D2123-3): a store call is not undone when its transaction rolls back, so an upload's
// row can stay `started` after the store completed or aborted it. Completing such an upload
// again is refused `UPLOAD_GONE` in plain words, keeping no revision; abandoning it then removes
// whatever the store kept under its key, an absent key counted as removed as R2's delete
// answers, and marks it abandoned. Nothing is left that a row names and the store still holds.
// Planted by calling the stand-in directly for the half that did not commit.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { c35World, type C35World } from './c35-world.ts';
import type { MediaStoreDouble } from './media-store-double.ts';
import {
  assetState,
  mediaCommands,
  mediaStore,
  outcome,
  type MediaCommands,
} from './media-command-world.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) console.warn('#2123 media recovery: DATABASE_URL is unset.');

let w: C35World;
let store: MediaStoreDouble;
let media: MediaCommands;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await c35World('m2123gone');
  store = mediaStore();
  media = mediaCommands(w, store);
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await w.world.drop();
});

/** The asset's key and store upload, and the revisions its review has. */
async function rowOf(assetId: string) {
  const [row] = await w.world.db.admin.execute<{
    key: string;
    upload: string;
    revisions: number;
  }>(
    `select a.object_key as key, a.upload_id as upload,
            (select count(*)::int from public.review_revisions v
              where v.review_id = a.review_id) as revisions
       from public.review_media_assets a where a.id = $1`,
    [assetId],
  );
  return row!;
}

describe.skipIf(serverUrl === undefined)('recovery after a store call kept no row', () => {
  it('an upload the store completed is refused UPLOAD_GONE, then abandoned removes its object', async () => {
    const { assetId } = await media.sent(w.taskA);
    const { key, upload, revisions } = await rowOf(assetId);
    const listed = await store.listParts(key, upload);
    if (!Array.isArray(listed)) throw new Error('the stand-in lost the upload');
    await store.complete(
      key,
      upload,
      listed.map((part: { readonly partNumber: number }) => part.partNumber),
    );
    expect(store.objects.has(key)).toBe(true);

    const again = await media.complete(w.ava, assetId);
    expect(outcome(again)).toBe('UPLOAD_GONE');
    if (isCommandRefusal(again)) {
      expect(again.fixes.join(' ')).toMatch(/abandon it and start again/iu);
      expect(JSON.stringify(again)).not.toContain(key);
      expect(JSON.stringify(again)).not.toContain(upload);
    }
    expect(await assetState(w, assetId)).toBe('started');
    expect((await rowOf(assetId)).revisions).toBe(revisions);

    expect(outcome(await media.abandon(w.ava, assetId))).toBe('applied');
    expect(store.objects.has(key)).toBe(false);
    expect(await assetState(w, assetId)).toBe('abandoned');
  });

  it('an upload the store aborted already is abandoned, its absent key counted removed', async () => {
    const { assetId } = await media.sent(w.taskA);
    const { key, upload } = await rowOf(assetId);
    expect(await store.abort(key, upload)).toBe(true);
    expect(outcome(await media.abandon(w.ava, assetId))).toBe('applied');
    expect(store.objects.has(key)).toBe(false);
    expect(await assetState(w, assetId)).toBe('abandoned');
  });
});
