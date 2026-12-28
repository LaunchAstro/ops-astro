// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: #2123 holder re-check: a media or page review whose client is not its task's (forced with the administrator's role) takes no upload or revision; each is refused NOT_FOUND and the store is asked nothing.
//
// #2123 (the director's note on #2126): a review keeps the client it was opened for, and the
// client lock refuses moving a task that has one, so a review whose client is not its task's
// client now should never be. If one is (forced here with the administrator's role), a media
// upload start or a page review open on that task is refused `NOT_FOUND`, judged at the task's
// client read under its lock, and writes nothing: no revision, no upload, no store call. The
// control: each applies before the review is moved.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { c35World, type C35World } from './c35-world.ts';
import type { MediaStoreDouble } from './media-store-double.ts';
import {
  mediaCommands,
  mediaState,
  mediaStore,
  outcome,
  type MediaCommands,
} from './media-command-world.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) console.warn('#2123 review holder: DATABASE_URL is unset.');

let w: C35World;
let store: MediaStoreDouble;
let media: MediaCommands;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await c35World('m2123holder');
  store = mediaStore();
  media = mediaCommands(w, store);
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await w.world.drop();
});

/** Every review of `kind` on task A moved to client B, as no command can. */
const moveReviews = async (kind: 'media' | 'page'): Promise<void> => {
  await w.world.db.admin.execute(
    'update public.reviews set party_id = $3 where business_id = $1 and task_id = $2 and kind = $4',
    [w.world.business, w.taskA, w.partyB, kind],
  );
};

describe.skipIf(serverUrl === undefined)('a review on another client than its task', () => {
  it('a media upload start on it is refused NOT_FOUND and asks the store nothing', async () => {
    expect(outcome(await media.start(w.ava, w.taskA))).toBe('applied');
    await moveReviews('media');
    const before = await mediaState(w);
    const calls = store.calls.length;
    expect(outcome(await media.start(w.ava, w.taskA))).toBe('NOT_FOUND');
    expect(await mediaState(w)).toStrictEqual(before);
    expect(store.calls.slice(calls)).toStrictEqual([]);
  });

  it('a page review open on it is refused NOT_FOUND and adds no revision', async () => {
    expect(outcome(await w.open(w.ava))).toBe('applied');
    await moveReviews('page');
    const revisions = await w.count('review_revisions', w.world.business);
    expect(outcome(await w.open(w.ava))).toBe('NOT_FOUND');
    expect(await w.count('review_revisions', w.world.business)).toBe(revisions);
  });
});
