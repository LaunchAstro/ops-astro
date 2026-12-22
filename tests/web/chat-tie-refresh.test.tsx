// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { DIRECT, GROUP, said, seventeenRooms } from '../surfaces/team-chat-stand-in.ts';
import { delayedRoom, expectReads, followed, open, settle } from './chat-live-fixture.tsx';

const marker = '2026-10-01T07:00:00.000Z';
const two = '2026-10-01T07:00:00.000002Z';
const three = '2026-10-01T07:00:00.000003Z';
const feed = '.chat-main .feed';

function tiedRoom() {
  const s = delayedRoom(seventeenRooms());
  const group = s.chats[GROUP];
  if (!group) throw new Error('Missing group');
  Object.assign(group.view, {
    joinedAt: '2026-10-01T06:00:00.000Z',
    lastRead: marker,
    unread: 0,
  });
  const append = () => {
    group.messages = [said('g1', 'p-cy', two), said('g2', 'p-bo', two)];
    group.view['unread'] = 1;
  };
  return { s, group, append };
}

it('a board signal recovers a tied append in room 17 once and a marker change needs no history', async () => {
  const { s, group, append } = tiedRoom();
  const m = await open(s, { chat: DIRECT, team: DIRECT });
  expect(followed(s)).not.toContain(`conversation:${GROUP}`);
  await m.type('.chat-main textarea', 'Draft in the open room');
  s.reads.length = 0;
  s.hold();
  append();
  s.send('conversation', 'board');
  await settle();
  expectReads(s, [GROUP], 1);
  expect(m.find('.tmc__glist .cbadge')).toBeNull();
  await act(s.release);
  await settle();
  expect(m.find('.tmc__glist .cbadge')?.textContent).toBe('1');
  group.view['unread'] = 0;
  s.send('conversation', 'board');
  await settle();
  expect(m.find('.tmc__glist .cbadge')).toBeNull();
  expect(m.find('.chat-main textarea')).toHaveProperty('value', 'Draft in the open room');
  expectReads(s, [GROUP], 2);
  expect(s.sent).toEqual([]);
});

it.each(['covered', 'missed'])(
  'a pending history that %s a tied append settles without a loop',
  async (when) => {
    const { s, append } = tiedRoom();
    const m = await open(s, { chat: GROUP, team: GROUP });
    s.reads.length = 0;
    s.hold();
    if (when === 'covered') append();
    s.send('invalidate', `conversation:${GROUP}`);
    await settle();
    if (when === 'missed') append();
    s.send('conversation', 'board');
    await settle();
    expectReads(s, [GROUP], 1);
    expect(m.find('.tmc__glist .cbadge')).toBeNull();
    expect(m.find('.chat-main .day--new')).toBeNull();
    await m.click(feed);
    await settle();
    expect(s.sent).toEqual([]);
    await act(s.release);
    await settle();
    expectReads(s, when === 'covered' ? [GROUP] : [GROUP, GROUP], 1);
    expect(m.find('.tmc__glist .cbadge')?.textContent).toBe('1');
    expect(m.find('.chat-main .day--new')?.nextElementSibling?.id).toBe('g2');
  },
);

it('history first keeps the opening divider and waits for the matching list before marking', async () => {
  const { s, group, append } = tiedRoom();
  append();
  const m = await open(s, { chat: GROUP, team: GROUP });
  s.reads.length = 0;
  group.messages = [
    said('g1', 'p-cy', three),
    said('g2', 'p-bo', three),
    said('g3', 'p-cy', three),
  ];
  s.send('invalidate', `conversation:${GROUP}`);
  await settle();
  expect(m.find('.tmc__glist .cbadge')?.textContent).toBe('2');
  await m.click(feed);
  await settle();
  expect(s.sent).toEqual([]);
  group.view['unread'] = 2;
  s.send('conversation', 'board');
  await settle();
  expectReads(s, [GROUP], 1);
  expect(m.find('.chat-main .day--new')?.nextElementSibling?.id).toBe('g2');
  await m.click(feed);
  group.view['unread'] = 0;
  await settle();
  expect(s.sent).toMatchObject([
    { at: '/chat/mark_read', body: { conversationId: GROUP, upTo: three } },
  ]);
  expect(m.find('.tmc__glist .cbadge')).toBeNull();
  expect(m.find('.chat-main .day--new')?.nextElementSibling?.id).toBe('g2');
  expectReads(s, [GROUP], 2);
});

it('focus then click sends one tied receipt even when the list is delayed', async () => {
  const { s, append } = tiedRoom();
  append();
  const m = await open(s, { chat: GROUP });
  let release: (() => void) | undefined;
  const pending = new Promise<{ unavailable: true; because: string }>((resolve) => {
    release = () => resolve({ unavailable: true, because: 'Offline' });
  });
  const reload = vi.spyOn(s.client, 'read').mockReturnValueOnce(pending);
  const region = m.host.querySelector<HTMLElement>(feed);
  if (!region) throw new Error('Missing feed');
  await act(() => region.focus());
  await settle();
  expect(reload).toHaveBeenCalledTimes(1);
  await m.click(feed);
  await settle();
  expect(s.sent).toMatchObject([
    { at: '/chat/mark_read', body: { conversationId: GROUP, upTo: two } },
  ]);
  release?.();
  await settle();
  await m.click(feed);
  await settle();
  expect(s.sent).toHaveLength(2);
});

it('a first history with only the original post cannot satisfy a later board increase', async () => {
  const { s, append } = tiedRoom();
  s.hold();
  const m = await open(s, { team: GROUP });
  expect(m.find('.tmc__conv [data-message]')).toBeNull();
  s.reads.length = 0;
  append();
  s.send('conversation', 'board');
  await settle();
  expectReads(s, [], 1);
  await act(s.release);
  await settle();
  expectReads(s, [GROUP], 1);
  expect(m.find('.tmc__conv [data-message="g2"]')).not.toBeNull();
  expect(m.find('.tmc__glist .cbadge')?.textContent).toBe('1');
  expect(s.sent).toEqual([]);
});
