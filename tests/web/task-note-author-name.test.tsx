// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// A task note names its author from the note itself. The task read carries
// each comment's `authorName` by the history's rule: the person's name, or
// null when this reader may not see that person. So an author who has only
// commented is named too, and the screen does no lookup of its own.
import { afterEach, expect, it } from 'vitest';
import type { InternalCommentView } from '../../packages/core-wire/src/index.ts';
import { comment } from './conversation-support.tsx';
import { open, transport } from './internal-task-mentions-support.tsx';
import type { Mounted } from '../surfaces/mount.tsx';

const ACTOR = '00000000-0000-4000-8000-0000000000a1';
const note = (authorName: string | null): InternalCommentView =>
  comment('note-1', 'internal', '2026-12-07T00:00:00Z', 'Plan is ready', {
    author: ACTOR,
    authorName,
  }) as unknown as InternalCommentView;
const authorOf = (view: Mounted) => view.find('[data-comment-id="note-1"]')?.textContent ?? '';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

it('names an author who has only commented, from the note', async () => {
  view = await open({ client: transport().client, comments: [note('Ada Alpha')] });
  expect(authorOf(view)).toContain('Ada Alpha');
  expect(authorOf(view)).not.toContain('Someone');
});

it('keeps the plain fallback for a reader not shown that person', async () => {
  view = await open({ client: transport().client, comments: [note(null)] });
  expect(authorOf(view)).toContain('Someone');
});

it('never prints a raw author id, uuid or not, when the read names no one', async () => {
  // A main red after #2601: the pins' made-up author 'p-1' printed as the name.
  view = await open({ client: transport().client, comments: [{ ...note(null), author: 'p-1' }] });
  expect(authorOf(view)).toContain('Someone');
  expect(authorOf(view)).not.toContain('p-1');
});
