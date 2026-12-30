// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #4061: the box a team note is edited in suggests people after an at-sign, and
// the edit names whoever was chosen. The list's keys never store or drop the
// words by accident, and a message to the client mentions nobody.

import { afterEach, describe, expect, it } from 'vitest';
import type { Mounted } from '../surfaces/mount.tsx';
import { tick } from './task-page-stub.tsx';
import { json, typeInto, unmountAll } from './perspective-support.tsx';
import { comment, conversing, key } from './conversation-support.tsx';

afterEach(unmountAll);

const ADA = '00000000-0000-4000-8000-000000000011';
const AT = '2026-09-20T01:00:00.000Z';
const BOX = '[data-comment-id="m1"] [data-comment-edit]';
const LIST = '[data-comment-id="m1"] [role="listbox"]';

const editing = async (
  audience: string,
  saved = 'my words',
): Promise<{ readonly seen: Mounted; readonly sent: ReturnType<typeof conversing>['sent'] }> => {
  const { view, sent, answers } = conversing([comment('m1', audience, AT, saved, { own: true })]);
  answers.set('/task/mentionable', () =>
    Promise.resolve(json({ ok: true, persons: [{ personId: ADA, name: 'Ada Synthetic' }] })),
  );
  const seen = await view();
  if (audience === 'client') await seen.click('#conversation-tab-client');
  await seen.click('[data-comment-id="m1"] [data-comment-act="edit"]');
  return { seen, sent };
};

/** Words that name Ada already, sent once without telling her, and Ada then chosen from the list. */
const NAMED = 'my words @Ada Synthetic ';
const chosenInTheSameWords = async (): ReturnType<typeof editing> => {
  const on = await editing('internal', NAMED);
  await typeInto(on.seen, BOX, 'my words @Ada');
  await key(on.seen, BOX, { key: 'Enter' });
  expect((on.seen.all(BOX)[0] as HTMLTextAreaElement).value).toBe(NAMED);
  return on;
};

describe('an edit that ends in the stored words', () => {
  it('is sent for the person chosen in it', async () => {
    const { seen, sent } = await chosenInTheSameWords();
    await key(seen, BOX, { key: 'Enter', ctrlKey: true });
    await tick();
    expect(sent).toMatchObject([
      { to: '/task/edit_comment', body: { commentId: 'm1', body: NAMED, mentions: [ADA] } },
    ]);
  });

  it('is dropped by Esc though a person was chosen', async () => {
    const { seen, sent } = await chosenInTheSameWords();
    await key(seen, BOX, { key: 'Escape' });
    await tick();
    expect(seen.all(BOX)).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('is not sent when nobody was chosen', async () => {
    const { seen, sent } = await editing('internal', NAMED);
    await key(seen, BOX, { key: 'Enter', ctrlKey: true });
    await tick();
    expect(seen.all(BOX)).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });
});

describe('mentioning in an edit', () => {
  it('chooses by Enter, then sends the words with the person', async () => {
    const { seen, sent } = await editing('internal');
    await typeInto(seen, BOX, 'my words @Ada');
    expect(seen.all(LIST)[0]?.textContent).toContain('@Ada Synthetic');
    await key(seen, BOX, { key: 'Enter' });
    expect((seen.all(BOX)[0] as HTMLTextAreaElement).value).toBe('my words @Ada Synthetic ');
    expect(sent).toHaveLength(0);
    await key(seen, BOX, { key: 'Enter', ctrlKey: true });
    await tick();
    expect(sent).toMatchObject([
      {
        to: '/task/edit_comment',
        body: { commentId: 'm1', body: 'my words @Ada Synthetic ', mentions: [ADA] },
      },
    ]);
  });

  it('names nobody once the chosen name is taken out again', async () => {
    const { seen, sent } = await editing('internal');
    await typeInto(seen, BOX, 'my words @Ada');
    await key(seen, BOX, { key: 'Enter' });
    await typeInto(seen, BOX, 'my other words');
    await key(seen, BOX, { key: 'Enter', ctrlKey: true });
    await tick();
    expect(sent[0]?.body['mentions']).toEqual([]);
  });

  it('Esc closes the list first and the edit second', async () => {
    const { seen, sent } = await editing('internal');
    await typeInto(seen, BOX, 'my words @Ada');
    await key(seen, BOX, { key: 'Escape' });
    expect(seen.all(LIST)).toHaveLength(0);
    expect((seen.all(BOX)[0] as HTMLTextAreaElement).value).toBe('my words @Ada');
    await key(seen, BOX, { key: 'Escape' });
    expect(seen.all(BOX)).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('a message to the client suggests nobody and sends no mentions', async () => {
    const { seen, sent } = await editing('client');
    await typeInto(seen, BOX, 'our words @Ada');
    expect(seen.all(LIST)).toHaveLength(0);
    await key(seen, BOX, { key: 'Enter', ctrlKey: true });
    await tick();
    expect(sent[0]?.body).toMatchObject({ body: 'our words @Ada' });
    expect(sent[0]?.body).not.toHaveProperty('mentions');
  });
});
