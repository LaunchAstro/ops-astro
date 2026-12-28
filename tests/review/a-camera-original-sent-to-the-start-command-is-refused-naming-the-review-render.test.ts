// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #2123 start operands: a camera original is refused naming the review render preset, a malformed declaration FIELD_VALUE_INVALID by field; neither writes a row or asks the store anything.
//
// #2123: `media.upload_start` refuses a camera original in plain words that name the review
// render preset, so the person knows what to export; a declaration it cannot read is refused
// `FIELD_VALUE_INVALID` naming each field it got wrong. Neither writes a media row or asks the
// store anything, and neither answer carries anything the caller did not send. The control: a
// review render of the same bytes starts.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { REVIEW_RENDER_PRESET } from '../../packages/core-records/src/index.ts';
import { c35World, type C35World } from './c35-world.ts';
import type { MediaStoreDouble } from './media-store-double.ts';
import {
  mediaCommands,
  mediaState,
  outcome,
  type MediaCommands,
  mediaStore,
} from './media-command-world.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) console.warn('#2123 camera original: DATABASE_URL is unset.');

let w: C35World;
let store: MediaStoreDouble;
let media: MediaCommands;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await c35World('m2123camera');
  store = mediaStore();
  media = mediaCommands(w, store);
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await w.world.drop();
});

describe.skipIf(serverUrl === undefined)('the start command and its declaration', () => {
  it('refuses a camera original naming the review render preset, and a malformed declaration by field', async () => {
    const before = await mediaState(w);
    const original = await media.start(w.ava, w.taskA, {
      type: 'video/quicktime',
      codec: 'apcn',
    });
    expect(outcome(original)).toBe('CAMERA_ORIGINAL');
    if (isCommandRefusal(original)) {
      expect(original.names).toStrictEqual(['codec']);
      expect(original.fixes.join(' ')).toContain(REVIEW_RENDER_PRESET);
    }

    const malformed = await media.start(w.ava, w.taskA, {
      kind: 'hologram',
      type: 'Video/MP4',
      byteCount: 1.5,
      codec: 'avc1;rm -rf',
      digest: 'md5:00',
    });
    expect(outcome(malformed)).toBe('FIELD_VALUE_INVALID');
    if (isCommandRefusal(malformed)) {
      expect(malformed.names).toStrictEqual(['kind', 'type', 'byteCount', 'codec', 'digest']);
      expect(JSON.stringify(malformed)).not.toContain('rm -rf');
    }
    expect(await mediaState(w)).toStrictEqual(before);
    expect(store.calls).toStrictEqual([]);

    expect(outcome(await media.start(w.ava, w.taskA))).toBe('applied');
    expect(store.calls).toStrictEqual(['open']);
  });
});
