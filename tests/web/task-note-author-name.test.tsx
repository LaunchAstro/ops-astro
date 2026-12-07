// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2580: a task note names its author. A comment carries its author's actor
// id, while the people read is keyed by person, so the name comes from the
// task's history, which names an actor only for a reader allowed to see them.
import { afterEach, expect, it } from 'vitest';
import type { HistoryEntry, InternalCommentView } from '../../packages/core-wire/src/index.ts';
import { comment } from './conversation-support.tsx';
import { open, transport } from './internal-task-mentions-support.tsx';
import type { Mounted } from '../surfaces/mount.tsx';

const ACTOR = '00000000-0000-4000-8000-0000000000a1';
const note = comment('note-1', 'internal', '2026-12-07T00:00:00Z', 'Plan is ready', {
  author: ACTOR,
}) as unknown as InternalCommentView;
const entry = (actorName: string | null): HistoryEntry => ({
  eventId: 'event-1',
  at: '2026-12-07T00:00:00Z',
  actorId: actorName === null ? null : ACTOR,
  actorKind: actorName === null ? null : 'person',
  actorName,
  personId: null,
  operation: 'task.comment',
});
const authorOf = (view: Mounted) => view.find('[data-comment-id="note-1"]')?.textContent ?? '';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

it("names a note's author from the task's history", async () => {
  view = await open({
    client: transport().client,
    comments: [note],
    history: [entry('Ada Alpha')],
  });
  expect(authorOf(view)).toContain('Ada Alpha');
  expect(authorOf(view)).not.toContain('Someone');
});

it('keeps the plain fallback for a reader not shown that person', async () => {
  view = await open({ client: transport().client, comments: [note], history: [entry(null)] });
  expect(authorOf(view)).toContain('Someone');
  expect(authorOf(view)).not.toContain('Ada Alpha');
});
