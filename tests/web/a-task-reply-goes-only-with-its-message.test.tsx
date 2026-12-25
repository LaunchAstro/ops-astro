// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// A reply is posted with the message it answers, to that message's audience,
// or it is not posted. It never goes out as a new message in its place.

import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Mounted } from '../surfaces/mount.tsx';
import { comment, conversing, key } from './conversation-support.tsx';
import { typeInto, unmountAll } from './perspective-support.tsx';
import { tick } from './task-page-stub.tsx';
import { clientMessage, page } from './task-split-support.tsx';

afterEach(async () => {
  vi.unstubAllEnvs();
  await unmountAll();
});

const note = {
  ...clientMessage,
  id: 'note',
  audience: 'internal',
  comment_type: 'note',
  body: 'A note',
};
const both = { comments: [clientMessage, note] };
const SEND = '#split-task-comment button[type="submit"]';

const tab = (view: Mounted, name: string): HTMLButtonElement => {
  const found = view
    .all('.dsplit__chat [role="tab"]')
    .find((one) => one.textContent?.startsWith(name));
  if (found === undefined) throw new Error(`no ${name} tab`);
  return found as HTMLButtonElement;
};
const open = async (view: Mounted, name: string): Promise<void> => {
  await act(() => tab(view, name).click());
};
const selected = (view: Mounted): string =>
  view.find('.dsplit__chat [role="tab"][aria-selected="true"]')?.textContent ?? '';

/** The message opened from the activity list, and Reply pressed on it. */
const replyFromActivity = async (view: Mounted, id: string): Promise<void> => {
  await view.click(`[data-activity-comment="${id}"]`);
  await view.click(`.dsplit__chat [data-comment-id="${id}"] [data-comment-act="reply"]`);
};
const posted = (sent: readonly { path: string; body: Record<string, unknown> }[]) =>
  sent.filter((one) => one.path.endsWith('/task/comment')).map((one) => one.body);

describe('a reply to a message opened from the activity list', () => {
  it.each([
    { from: 'Client', id: 'note', to: 'Internal', audience: 'internal', commentType: 'note' },
    {
      from: 'Internal',
      id: 'client-message',
      to: 'Client',
      audience: 'client',
      commentType: 'client',
    },
  ])('opened from $from, it is written on $to and goes with its message', async (one) => {
    const { view, sent } = await page(both);
    await open(view, one.from);
    await replyFromActivity(view, one.id);
    const shown = { tab: selected(view), replying: view.find('[data-comment="replying"]') };
    await view.type('#split-comment-body', 'An answer');
    await view.click(SEND);
    await tick();
    // What was sent first: the rest only says how the box showed it.
    const { audience, commentType } = one;
    expect(posted(sent)).toMatchObject([
      { body: 'An answer', audience, commentType, parentId: one.id },
    ]);
    expect(shown.tab).toContain(one.to);
    expect(shown.replying).not.toBeNull();
  });

  it('words already typed on Internal stay there until the other tab is opened', async () => {
    const { view, sent } = await page(both);
    await view.type('#split-comment-body', 'Typed on Internal');
    await replyFromActivity(view, 'client-message');
    await key(view, '#split-comment-body', { key: 'Enter' });
    await view.click(SEND);
    await tick();
    expect(posted(sent)).toStrictEqual([]);
    expect(selected(view)).toContain('Internal');
    expect(view.find('[data-comment="reply-astray"]')?.textContent).toContain('on Client');
    expect(view.host.querySelector<HTMLButtonElement>(SEND)?.disabled).toBe(true);

    await open(view, 'Client');
    expect(view.find('[data-comment="reply-astray"]')).toBeNull();
    await view.click(SEND);
    await tick();
    expect(posted(sent)).toMatchObject([
      { body: 'Typed on Internal', audience: 'client', parentId: 'client-message' },
    ]);
  });
});

describe('a reply whose message has gone', () => {
  it.each(['internal', 'client'])('on %s is not posted until it is cancelled', async (audience) => {
    const at = '2026-09-21T02:00:00.000Z';
    const { view, sent } = conversing([comment('m1', audience, at)], []);
    const seen = await view();
    await seen.click(`#conversation-tab-${audience}`);
    await seen.click('[data-comment-id="m1"] [data-comment-act="reply"]');
    await typeInto(seen, '#comment-body', 'An answer');
    await seen.click('[data-refresh="task"]');
    await tick();
    await key(seen, '#comment-body', { key: 'Enter' });
    await seen.click('[data-comment="post"]');
    await tick();
    expect(sent).toStrictEqual([]);
    expect(seen.find('[data-comment="reply-astray"]')?.textContent).toContain('no longer here');

    await seen.click('[data-comment="reply-astray"] button');
    await seen.click('[data-comment="post"]');
    await tick();
    expect(sent.map((one) => one.body)).toMatchObject([{ body: 'An answer', audience }]);
    expect(sent[0]?.body).not.toHaveProperty('parentId');
  });
});
