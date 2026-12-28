// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// A message edited in two tabs (#3795). Once the server has said the message
// changed, leaving the box stores nothing: the newer words are shown, and the
// person saves over them or keeps them. Leaving the box still stores an edit
// nobody has refused.

import { afterEach, expect, it } from 'vitest';
import type { Mounted } from '../surfaces/mount.tsx';
import { blur, comment, conversing, key } from './conversation-support.tsx';
import { json, typeInto, unmountAll } from './perspective-support.tsx';
import { tick } from './task-page-stub.tsx';

afterEach(unmountAll);

const SHOWN = '2026-09-20T03:00:00.000Z';
const NEWER = '2026-09-20T04:00:00.000Z';
const message = (body: string, edited_at: string) => [
  comment('m1', 'internal', '2026-09-20T01:00:00.000Z', body, { own: true, edited_at }),
];
const BOX = '[data-comment-id="m1"] [data-comment-edit]';
const EDIT = '/task/edit_comment';
const STALE = { refused: true, code: 'VERSION_STALE', names: ['expectedEditedAt'], fixes: [] };

/** This tab's edit, refused because another tab's was stored first. */
async function refused() {
  const { view, sent, answers } = conversing(
    message('the first words', SHOWN),
    message('the other tab’s words', NEWER),
  );
  answers.set(EDIT, () => Promise.resolve(json(STALE, 409)));
  const seen = await view();
  await seen.click('[data-comment-id="m1"] [data-comment-act="edit"]');
  await typeInto(seen, BOX, 'this tab’s words');
  await key(seen, BOX, { key: 'Enter', ctrlKey: true });
  await tick();
  answers.delete(EDIT);
  return { seen, sent };
}
const wordsIn = (seen: Mounted) => seen.host.querySelector<HTMLTextAreaElement>(BOX)?.value;

it('leaving the box after the refusal sends nothing, and shows both words', async () => {
  const { seen, sent } = await refused();
  await blur(seen, BOX);
  await tick();
  expect(sent).toHaveLength(1);
  expect(wordsIn(seen)).toBe('this tab’s words');
  expect(seen.find('[data-comment-newer]')?.textContent).toContain('the other tab’s words');
});

it('saving on purpose replaces the newer words, against the message as shown', async () => {
  const { seen, sent } = await refused();
  await blur(seen, BOX);
  await seen.click('[data-newer="save"]');
  await tick();
  expect(sent.map((one) => one.body)).toMatchObject([
    { body: 'this tab’s words', expectedEditedAt: SHOWN },
    { body: 'this tab’s words', expectedEditedAt: NEWER },
  ]);
});

it('keeping the newer words closes the box and sends nothing', async () => {
  const { seen, sent } = await refused();
  await seen.click('[data-newer="keep"]');
  await tick();
  expect(sent).toHaveLength(1);
  expect(wordsIn(seen)).toBeUndefined();
});

it('leaving the box still stores an edit nobody has refused', async () => {
  const { view, sent } = conversing(message('the first words', SHOWN));
  const seen = await view();
  await seen.click('[data-comment-id="m1"] [data-comment-act="edit"]');
  await typeInto(seen, BOX, 'better words');
  await blur(seen, BOX);
  await tick();
  expect(sent).toMatchObject([{ to: EDIT, body: { body: 'better words' } }]);
});
