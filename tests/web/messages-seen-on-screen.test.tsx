// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #4055: messages are read once the newest is on screen in a window in front,
// with no click; scrolled away or behind another window, nothing is marked. A
// chat thread marks its own, and a task's tab the audience it shows.

import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatScreen } from '../../apps/web/src/screens/Chat.tsx';
import { TeamScreen } from '../../apps/web/src/screens/Team.tsx';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { screen } from '../surfaces/seen-fixture.ts';
import { DIRECT, GROUP, server } from '../surfaces/team-chat-stand-in.ts';
import { comment, conversing } from './conversation-support.tsx';
import { unmountAll } from './perspective-support.tsx';
import { tick } from './task-page-stub.tsx';

const AT = {
  g1: '2026-10-01T07:00:00.000Z',
  g2: '2026-10-01T07:01:00.000Z',
  r1: '2026-10-01T07:02:00.000Z',
};
let on: ReturnType<typeof screen>;

beforeEach(() => {
  on = screen();
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
});
afterEach(async () => {
  await unmountAll();
  on.restore();
});

const wait = async (): Promise<void> => {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });
  });
};

/** The chat page's own feed, however many turns its reads take; else what stands there instead. */
const drawn = async (m: Mounted, deadline = Date.now() + 2000): Promise<void> => {
  await wait();
  if (m.find('.chat-main .feed [data-message]') !== null) return;
  if (Date.now() > deadline) throw new Error(`no chat feed was drawn: ${m.text().slice(0, 300)}`);
  await drawn(m, deadline);
};

/** The group: a first message with one reply under it, then a second message. */
async function chat(
  address = `/chat?conversation=${GROUP}`,
  replies: readonly { readonly id: string; readonly at: string }[] = [],
) {
  const s = server();
  const group = s.chats[GROUP]!;
  const first = group.messages[0]!;
  group.messages.push({ ...first, id: 'g2', at: AT.g2 }, {
    ...first,
    id: 'r1',
    at: AT.r1,
    parentId: 'g1',
  } as typeof first);
  for (const reply of replies)
    group.messages.push({ ...first, ...reply, parentId: 'g1' } as typeof first);
  group.view['lastMessageAt'] = replies.at(-1)?.at ?? AT.r1;
  // As the server counts it: the page marks nothing while its count and its messages differ.
  group.view['unread'] = group.messages.length;
  const paths: string[] = [];
  const m: Mounted = await mount(
    <ChatScreen
      client={s.client}
      storage={null}
      grantKey="alpha:me:0"
      address={address}
      navigate={(path) => paths.push(path)}
    />,
  );
  await drawn(m);
  await wait();
  const marks = () =>
    s.sent
      .filter((one) => one.at === '/chat/mark_read')
      .map(({ body }) =>
        Object.fromEntries(Object.entries(body).filter(([name]) => name !== 'operationId')),
      );
  return { s, m, marks, paths };
}

it('a conversation is marked once its newest message is on screen, without a click', async () => {
  const { marks } = await chat();
  expect(marks()).toEqual([]);
  await on.show('g2');
  await wait();
  expect(marks()).toEqual([{ conversationId: GROUP, upTo: AT.r1 }]);
});

it('a newest message only partly on screen marks nothing, nor does a click then', async () => {
  const { m, marks } = await chat();
  await on.show('g2', false);
  await m.click('.chat-main .feed');
  await wait();
  expect(marks()).toEqual([]);
});

it('a window behind another marks nothing until it comes to the front', async () => {
  on.behind();
  const { marks } = await chat();
  await on.show('g2');
  await wait();
  expect(marks()).toEqual([]);
  await on.bringToFront();
  await wait();
  expect(marks()).toHaveLength(1);
});

it('a conversation with nothing unread is still marked, so a mention passed by a send closes', async () => {
  const s = server();
  s.chats[GROUP]!.view['unread'] = 0;
  s.chats[GROUP]!.view['lastRead'] = AT.g1;
  const m = await mount(
    <ChatScreen
      client={s.client}
      storage={null}
      grantKey="alpha:me:0"
      address={`/chat?conversation=${GROUP}`}
      navigate={() => {}}
    />,
  );
  await drawn(m);
  await wait();
  await on.show('g1');
  await wait();
  expect(s.sent.map((one) => one.body['upTo'])).toEqual([AT.g1]);
});

it('a link to a reply opens its thread, and seeing it marks that thread alone', async () => {
  const { m, marks } = await chat(`/chat?conversation=${GROUP}#r1`);
  expect(m.find('.chat-thread [data-message="r1"]')).not.toBeNull();
  await on.show('r1');
  await wait();
  expect(marks()).toEqual([{ conversationId: GROUP, upTo: AT.r1, threadId: 'g1' }]);
});

it('a mark that fails is tried again at the next look', async () => {
  const { s, m, marks } = await chat();
  s.state.unanswered = 'before';
  await on.show('g2');
  await wait();
  s.state.unanswered = null;
  await m.click('.chat-main .feed');
  await wait();
  expect(marks()).toHaveLength(2);
});

it('a link to an older message marks up to that one when it is seen, and no further', async () => {
  const { marks } = await chat(`/chat?conversation=${GROUP}#g1`);
  await on.show('g1', false);
  await wait();
  expect(marks()).toEqual([]);
  await on.show('g1');
  await wait();
  expect(marks()).toEqual([{ conversationId: GROUP, upTo: AT.g1 }]);
  await on.show('g2');
  await wait();
  expect(marks().slice(1)).toEqual([{ conversationId: GROUP, upTo: AT.r1 }]);
});

it('a link to an older reply marks its thread up to that one', async () => {
  const newer = '2026-10-01T07:03:00.000Z';
  const { marks } = await chat(`/chat?conversation=${GROUP}#r1`, [{ id: 'r2', at: newer }]);
  await on.show('r1');
  await wait();
  expect(marks()).toEqual([{ conversationId: GROUP, upTo: AT.r1, threadId: 'g1' }]);
  await on.show('r2');
  await wait();
  expect(marks().slice(1)).toEqual([{ conversationId: GROUP, upTo: newer, threadId: 'g1' }]);
});

const TEAM = [
  ['direct', '[data-person="p-bo"] button.tmc__face', DIRECT, 'm2'],
  ['group', `[data-group="${GROUP}"]`, GROUP, 'g1'],
] as const;

it.each(TEAM)('choosing a %s conversation in the Team panel marks nothing yet', async (...one) => {
  const [, door, conversationId, newest] = one;
  on.behind();
  const s = server();
  const m = await mount(<TeamScreen client={s.client} grantKey="alpha:me:0" />);
  await wait();
  await wait();
  await m.click(door);
  await wait();
  expect(s.sent).toEqual([]);
  // On screen, in a window behind another: still nothing has been read.
  await on.show(newest);
  await wait();
  expect(s.sent).toEqual([]);
  await on.bringToFront();
  await wait();
  expect(s.sent).toMatchObject([{ at: '/chat/mark_read', body: { conversationId } }]);
});

it.each(TEAM)(
  'a mark that fails in the Team panel is tried again too: a %s conversation',
  async (...one) => {
    const [, door, conversationId, newest] = one;
    const s = server();
    const m = await mount(<TeamScreen client={s.client} grantKey="alpha:me:0" />);
    await wait();
    await wait();
    s.state.unanswered = 'before';
    await m.click(door);
    await wait();
    expect(s.sent).toEqual([]);
    await on.show(newest);
    await wait();
    expect(s.sent).toHaveLength(1);
    s.state.unanswered = null;
    await m.click('.tmc__conv .tmc__scroll');
    await wait();
    expect(s.sent).toHaveLength(2);
    expect(s.sent.at(-1)).toMatchObject({ at: '/chat/mark_read', body: { conversationId } });
  },
);

const TASK = [
  comment('t1', 'internal', '2026-09-20T01:00:00.000Z'),
  comment('t2', 'internal', '2026-09-20T02:00:00.000Z'),
  comment('t3', 'client', '2026-09-20T03:00:00.000Z'),
  // The newest note sits under the first one.
  comment('t4', 'internal', '2026-09-20T04:00:00.000Z', 'a reply', { parent: 't1' }),
];

it('a task’s messages are marked by the newest on the tab showing, once', async () => {
  const { view, sent } = conversing(TASK);
  const page = await view();
  await on.show('t2');
  expect(sent).toEqual([]);
  await on.show('t4');
  await tick();
  await on.show('t4');
  await tick();
  expect(sent).toMatchObject([
    {
      to: '/task/mark_read',
      body: { recordId: expect.any(String), upTo: TASK[3]!.posted_at, audience: 'internal' },
    },
  ]);
  expect(sent).toHaveLength(1);
  expect(page.find('[data-comment-id="t3"]')).toBeNull();
});

it('a task link opens on the message it names, whichever tab holds it, and goes there once', async () => {
  const { view } = conversing(TASK);
  const page = await view('/tasks/Proj-Verity-Pacing#t3');
  await tick();
  expect(document.activeElement).toBe(page.find('[data-comment-id="t3"]'));
});

it('a task link to an older message marks up to that one, in its own audience', async () => {
  const { view, sent } = conversing(TASK);
  await view('/tasks/Proj-Verity-Pacing#t3');
  await tick();
  await on.show('t3');
  await tick();
  await on.show('t3');
  await tick();
  const marks = sent.filter((one) => one.to === '/task/mark_read');
  expect(marks.map((one) => [one.body['upTo'], one.body['audience']])).toEqual([
    [TASK[2]!.posted_at, 'client'],
  ]);
});
