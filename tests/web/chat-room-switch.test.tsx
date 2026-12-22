// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { DIRECT, GROUP, said, server, seventeenRooms } from '../surfaces/team-chat-stand-in.ts';
import {
  delayedRoom,
  except,
  expectReads,
  followed,
  open,
  screens,
  settle,
} from './chat-live-fixture.tsx';

const rooms = [
  { kind: 'group', id: GROUP, other: DIRECT, click: `[data-group="${GROUP}"]` },
  { kind: 'direct', id: DIRECT, other: GROUP, click: '[data-person="p-bo"] .tmc__face' },
];

it.each(rooms)(
  'Team reads a missed edit on switching to the 17th $kind',
  async ({ id, other, click }) => {
    const s = seventeenRooms(id);
    const room = s.chats[id]!;
    Object.assign(room.view, { lastRead: room.view['lastMessageAt'], unread: 0 });
    const m = await open(s, { team: other });
    expect(followed(s)).not.toContain(`conversation:${id}`);
    room.messages[0]!.body = 'Edited while away';
    s.reads.length = 0;
    await m.click(click);
    await settle();
    expect(m.find('.tmc__conv')?.textContent).toContain('Edited while away');
    expectReads(s, [id]);
    expect(followed(s)).toContain(`conversation:${id}`);
    expect(followed(s)).not.toContain(`conversation:${other}`);
    expect(s.sent).toEqual([]);
  },
);

it.each(rooms)(
  'Chat reads the 17th $kind on navigation without waiting for a signal',
  async ({ id, other }) => {
    const s = seventeenRooms(id);
    const m = await open(s, { chat: other });
    expect(followed(s)).not.toContain(`conversation:${id}`);
    const message = s.chats[id]!.messages[0]!;
    message.body = 'Edited while away';
    message.reactions = [{ emoji: '🚀', count: 2, mine: false }];
    s.reads.length = 0;
    await m.render(screens(s, { chat: id }));
    await settle();
    expect(m.find('.chat-page')?.textContent).toContain('Edited while away');
    expect(m.find('[aria-label="Rocket: 2"]')?.getAttribute('aria-pressed')).toBe('false');
    expectReads(s, [id]);
    expect(followed(s)).not.toContain(`conversation:${other}`);
    expect(s.sent).toEqual([]);
  },
);

it('Chat without the rail catches up the room on entry and keeps the original poll time', async () => {
  const s = seventeenRooms();
  const m = await open(s, { chat: DIRECT, standalone: true });
  await settle(20_000);
  s.chats[GROUP]!.messages[0]!.body = 'Edited while away';
  s.reads.length = 0;
  await m.render(screens(s, { chat: GROUP, standalone: true }));
  await settle();
  expect(m.text()).toContain('Edited while away');
  expectReads(s, [GROUP]);
  s.reads.length = 0;
  await settle(10_000);
  expectReads(s, except(s, DIRECT));
});

it('selecting an already followed room picks up a missed reaction once', async () => {
  const s = server();
  const room = s.chats[GROUP]!;
  Object.assign(room.view, { lastRead: room.view['lastMessageAt'], unread: 0 });
  const m = await open(s, { chat: DIRECT });
  expect(followed(s)).toContain(`conversation:${GROUP}`);
  room.messages[0]!.reactions = [{ emoji: '🚀', count: 2, mine: false }];
  s.reads.length = 0;
  await m.render(screens(s, { chat: GROUP }));
  await settle();
  expect(m.find('[aria-label="Rocket: 2"]')).not.toBeNull();
  expectReads(s, [GROUP]);
  expect(s.sent).toEqual([]);
  await m.render(screens(s, { chat: `${GROUP}&thread=g1` }));
  await settle();
  expect(m.find('.chat-thread [aria-label="Rocket: 2"]')).not.toBeNull();
  expectReads(s, [GROUP]);
  expect(s.sent).toEqual([]);
});

it('entering an unread thread marks the visible room and refreshes the list once', async () => {
  const s = server();
  const m = await open(s, { chat: DIRECT, team: DIRECT });
  const message = s.chats[GROUP]!.messages[0]!;
  message.reactions = [{ emoji: '🚀', count: 2, mine: false }];
  s.reads.length = 0;
  await m.render(screens(s, { chat: GROUP, team: DIRECT }));
  await settle();
  expect(m.find('[aria-label="Rocket: 2"]')).not.toBeNull();
  expect(m.find('.tmc__glist .cbadge')?.textContent).toBe('1');
  expectReads(s, [GROUP]);
  expect(s.sent).toEqual([]);

  await m.render(screens(s, { chat: `${GROUP}&thread=g1`, team: DIRECT }));
  expect(document.activeElement).toBe(m.find('[aria-label="Back to conversation"]'));
  expect(m.find('.chat-thread .day--new')).not.toBeNull();
  expectReads(s, [GROUP]);
  await settle();
  expect(s.sent).toEqual([
    {
      at: '/chat/mark_read',
      body: { conversationId: GROUP, upTo: message.at, operationId: expect.any(String) },
    },
  ]);
  expectReads(s, [GROUP], 1);
  expect(m.find('.chat-thread [aria-label="Rocket: 2"]')).not.toBeNull();
  expect(m.find('.chat-thread .day--new')).toBeNull();
  expect(m.find('.tmc__glist .cbadge')).toBeNull();
  expect(m.find('[data-person="p-bo"] .cbadge')?.textContent).toBe('1');
});

it('the dock and page load once, share a poll, then stop when only the rail is left', async () => {
  const s = seventeenRooms();
  const m = await open(s, { team: GROUP, chat: GROUP });
  expectReads(s, Object.keys(s.chats), 1);
  s.reads.length = 0;
  s.chats[GROUP]!.messages[0]!.body = 'Both screens';
  await settle(30_000);
  expectReads(s, except(s, DIRECT));
  expect(m.find('.tmc__conv')?.textContent).toContain('Both screens');
  expect(m.find('.chat-page')?.textContent).toContain('Both screens');
  await m.render(screens(s, {}));
  s.reads.length = 0;
  await settle(30_000);
  expect(followed(s)).toEqual([]);
  expect(s.reads).toEqual([]);
  expect(s.sent).toEqual([]);
});

it('a hidden room switch waits for one foreground refresh across Team and Chat', async () => {
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const s = seventeenRooms();
  const m = await open(s, { team: DIRECT, chat: DIRECT });
  visible.mockReturnValue('hidden');
  await act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  s.reads.length = 0;
  await m.render(screens(s, { team: GROUP, chat: GROUP }));
  s.chats[GROUP]!.messages[0]!.body = 'Recovered';
  s.send('invalidate', `conversation:${GROUP}`);
  await settle(150_000);
  expect(s.reads).toEqual([]);
  visible.mockReturnValue('visible');
  await act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await settle();
  expectReads(s, except(s, DIRECT), 1);
  expect(m.find('.tmc__conv')?.textContent).toContain('Recovered');
  expect(m.find('.chat-page')?.textContent).toContain('Recovered');
  expect(s.sent).toEqual([]);
});

it('one list and one message read cover paired signals for both screens', async () => {
  const s = seventeenRooms(DIRECT);
  const m = await open(s, { team: '', chat: DIRECT });
  s.reads.length = 0;
  const room = s.chats[DIRECT]!;
  const at = '2026-10-03T10:00:00.000Z';
  room.messages.push(said('m3', 'p-bo', at));
  Object.assign(room.view, { lastMessageAt: at, unread: 2 });
  s.send('conversation', 'board');
  s.send('invalidate', `conversation:${DIRECT}`);
  await settle();
  expect(m.find('[data-person="p-bo"] .cbadge')?.textContent).toBe('2');
  expect(m.find('.chat-page [data-message="m3"]')).not.toBeNull();
  expectReads(s, [DIRECT], 1);
  expect(s.sent).toEqual([]);
});

it('a list arriving before its paired message waits for that answer', async () => {
  const s = delayedRoom();
  const m = await open(s, { chat: GROUP });
  const room = s.chats[GROUP]!;
  const at = '2026-10-03T10:00:00.000Z';
  room.messages.push(said('g2', 'p-bo', at));
  Object.assign(room.view, { lastMessageAt: at, unread: 2 });
  s.reads.length = 0;
  s.hold();
  s.send('invalidate', `conversation:${GROUP}`);
  s.send('conversation', 'board');
  await settle();
  await act(s.release);
  await settle();
  expect(m.text()).toContain('words g2');
  expectReads(s, [GROUP], 1);
  expect(s.sent).toEqual([]);
});

it('a delayed history cannot restore the unread badge after a newer list marker', async () => {
  const s = delayedRoom();
  const m = await open(s, { team: GROUP });
  const badge = () => m.find(`[data-group="${GROUP}"]`)?.closest('li')?.querySelector('.cbadge');
  expect(badge()?.textContent).toBe('1');
  s.reads.length = 0;
  s.hold();
  s.send('invalidate', `conversation:${GROUP}`);
  await settle();
  const { view } = s.chats[GROUP]!;
  Object.assign(view, { lastRead: view['lastMessageAt'], unread: 0 });
  s.send('conversation', 'board');
  await settle();
  expect(badge()).toBeNull();
  await act(s.release);
  await settle();
  expect(badge()).toBeNull();
  expect(m.find('.tmc__conv [data-message="g1"]')).not.toBeNull();
  expectReads(s, [GROUP], 1);
  expect(s.sent).toEqual([]);
});

it('a late answer cannot replace a newer selection or restart reads after close', async () => {
  const s = delayedRoom();
  const m = await open(s, { chat: GROUP });
  s.hold();
  s.send('invalidate', `conversation:${GROUP}`);
  await settle();
  await m.render(screens(s, { chat: DIRECT }));
  await settle();
  s.chats[GROUP]!.messages[0]!.body = 'Newer edit';
  s.reads.length = 0;
  await m.render(screens(s, { chat: GROUP }));
  await settle();
  await act(s.release);
  await settle();
  expect(m.text()).toContain('Newer edit');
  expectReads(s, [GROUP]);
  s.hold();
  s.send('invalidate', `conversation:${GROUP}`);
  await settle();
  await m.unmount();
  s.reads.length = 0;
  await act(s.release);
  await settle(30_000);
  expect(s.reads).toEqual([]);
  expect(s.sent).toEqual([]);
});
