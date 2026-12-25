// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { isUnread, readReceipt, unreadOf } from '../../packages/ui/src/index.ts';
import type { ChatConversationView, ChatMessageView } from '../../packages/core-wire/src/index.ts';
import { keepHistory, readable, type Kept } from '../../apps/web/src/screens/team/chat-history.ts';
import { DIRECT, said } from '../surfaces/team-chat-stand-in.ts';

const me = 'p-me';
const other = 'p-bo';
const marker = '2026-10-01T10:00:00.000Z';
const two = '2026-10-01T10:00:00.000002Z';
const three = '2026-10-01T10:00:00.000003Z';
const later = '2026-10-01T10:00:00.001Z';
const room: ChatConversationView = {
  conversationId: DIRECT,
  kind: 'direct',
  members: [me, other],
  name: null,
  joinedAt: '2026-10-01T09:00:00.000Z',
  lastMessageAt: marker,
  lastRead: marker,
  unread: 1,
  canManage: false,
};

function history(
  messages: readonly ChatMessageView[],
  view = room,
  previous?: Kept,
  lastRead = view.lastRead,
) {
  const answer = { ok: true, conversationId: DIRECT, lastRead, messages } as const;
  const held = keepHistory(view, answer, me, previous);
  const thread = { ...readable(view, held, me), with: other };
  return {
    held,
    count: unreadOf(thread, me),
    receipt: readReceipt(thread, me),
    ids: thread.messages.filter((one) => isUnread(thread, one, me)).map((one) => one.id),
  };
}

it('uses room order across roots, replies and messages strictly after the marker', () => {
  const messages = [
    said('z', other, three),
    { ...said('reply', other, three), parentId: 'z' },
    said('a', other, three),
    said('next', other, later),
  ];
  const view = { ...room, lastMessageAt: later, unread: 3 };
  expect(history(messages, view)).toMatchObject({
    ids: ['reply', 'a', 'next'],
    receipt: later,
    count: 3,
  });
  expect(history(messages, { ...view, unread: 2 }).ids).toEqual(['a', 'next']);
});

it('marks the latest visible reply and accepts a singleton with no incoming prefix read', () => {
  expect(history([said('one', other, marker)])).toMatchObject({ ids: ['one'], receipt: marker });
  const reply = { ...said('second', other, two), parentId: 'one' };
  expect(history([said('one', other, two), reply])).toMatchObject({
    ids: ['second'],
    receipt: two,
  });
});

it('a send covers earlier incoming messages, never a following tied reply', () => {
  const messages = [
    said('early', other, three),
    said('mine', me, three),
    said('last', other, three),
  ];
  expect(history(messages)).toMatchObject({ ids: ['last'], receipt: three });
  expect(history(messages, { ...room, unread: 2 })).toMatchObject({ count: 0, receipt: null });
  expect(history([said('mine', me, marker)], { ...room, unread: 0 })).toMatchObject({
    count: 0,
    receipt: null,
  });
  const sentLater = [said('early', other, marker), said('mine', me, later)];
  expect(history(sentLater, { ...room, lastMessageAt: later })).toMatchObject({
    ids: [],
    receipt: null,
  });
});

it('ignores conflicting counts, split milliseconds and an older list marker', () => {
  const messages = [said('a', other, two), said('b', other, two)];
  expect(history(messages, { ...room, unread: 1.5 }).receipt).toBeNull();
  expect(history(messages, { ...room, unread: 3 }).receipt).toBeNull();
  expect(history(messages.slice(1))).toMatchObject({ ids: [], receipt: null });
  expect(history(messages, { ...room, lastMessageAt: later }).receipt).toBeNull();
  const newer = history(messages, { ...room, lastRead: null, unread: 2 }, undefined, marker);
  expect(newer).toMatchObject({ count: 0, receipt: null });
  expect(history(messages, room, newer.held)).toMatchObject({ ids: ['b'], receipt: two });
});

it('keeps the known prefix when history outpaces a plausible old count, then pairs the answers', () => {
  const old = history([said('a', other, two), said('b', other, two)]);
  const messages = [said('a', other, three), said('b', other, three), said('c', other, three)];
  const ahead = history(messages, room, old.held);
  expect(ahead).toMatchObject({ ids: ['b', 'c'], receipt: null });
  const paired = history(messages, { ...room, unread: 2 }, ahead.held);
  expect(paired).toMatchObject({ ids: ['b', 'c'], receipt: three });
  const cleared = history(messages, { ...room, unread: 0 }, paired.held);
  expect(history(messages, room, cleared.held)).toMatchObject({ count: 0, receipt: null });
});

it('retains the forward marker through a delayed list and history', () => {
  const messages = [said('first', other, marker), said('new', other, later)];
  const latest = { ...room, lastMessageAt: later, lastRead: later, unread: 0 };
  const read = history(messages, latest);
  const behind = history(messages, { ...latest, lastRead: marker, unread: 1 }, read.held);
  expect(behind).toMatchObject({ ids: [], receipt: null });
  expect(history(messages, latest, behind.held, marker)).toMatchObject({ ids: [], receipt: null });
});

it('an active room without a join stamp keeps strict time and cannot infer tied reads', () => {
  const legacy = { ...room, joinedAt: null };
  const messages = [said('a', other, two), said('b', other, two)];
  expect(history(messages, legacy)).toMatchObject({ count: 0, receipt: null });
  const ordinary = [said('a', other, marker), said('b', other, later)];
  expect(history(ordinary, { ...legacy, lastMessageAt: later })).toMatchObject({
    ids: ['b'],
    receipt: later,
  });
});

it('a send arriving ahead of the list invalidates an unread prefix it covered', () => {
  const earlier = history([said('a', other, two), said('b', other, two)]);
  const sent = [said('a', other, three), said('b', other, three), said('mine', me, three)];
  expect(history(sent, room, earlier.held)).toMatchObject({ count: 0, receipt: null });
});

it('does not resolve a repeated visible ID as two distinct messages', () => {
  expect(history([said('a', other, two), said('a', other, two)])).toMatchObject({
    count: 0,
    receipt: null,
  });
});
