// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { ChatScreen } from '../../apps/web/src/screens/Chat.tsx';
import { TeamScreen } from '../../apps/web/src/screens/Team.tsx';
import { ChatListProvider } from '../../apps/web/src/screens/team/chat-list.tsx';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { heldServer } from '../surfaces/team-chat-held-stand-in.ts';
import { DIRECT, GROUP, said, server, seventeenRooms } from '../surfaces/team-chat-stand-in.ts';
import { FakeRealtime } from '../support/fake-realtime.ts';
import { hostedLive } from '../support/hosted-live.ts';
import { except, expectReads, open, settle } from './chat-live-fixture.tsx';

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Unexpected network request');
    }),
  );
});

const team = '.tmc__conv';
const chat = '.chat-page';
const composer = '.tmc__conv .composer input';
const badge = '.tmc__glist .cbadge';
const lost = 'the answer was lost';

function both(m: Mounted, words: string) {
  expect(m.host.querySelector(team)?.textContent).toContain(words);
  expect(m.host.querySelector(chat)?.textContent).toContain(words);
}

async function roomSeventeen(order?: string) {
  const socket = new FakeRealtime().install();
  const api = seventeenRooms(GROUP, order === 'immediate');
  // #3449: make the selected topic last in the sorted rejoin, as in the mounted gap.
  const selected = order ? '33333333-3333-4333-8333-000000000017' : GROUP;
  if (order) {
    const room = api.chats[GROUP]!;
    delete api.chats[GROUP];
    room.view['conversationId'] = selected;
    api.chats[selected] = room;
  }
  const hosted = hostedLive({
    businessKey: 'alpha',
    businessId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    personId: 'p-me',
    rest: api.fetch,
  });
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: hosted.fetch,
  });
  const m = await open({ ...api, client }, { chat: selected, team: selected });
  await settle(order ? 250 : 5000);
  both(m, 'words g1');
  const channel = hosted.channel(`conversation:${selected}`);
  expect(socket.held()).toContain(channel);
  expect(socket.held().filter((name) => name.includes(':conversation:'))).toHaveLength(16);
  api.reads.length = 0;
  await m.type(composer, 'Unsent from Team');
  return { api, socket, m, channel, selected };
}

it.each(['immediate', 'delayed'])(
  'a quick rejoin reads each followed room once with %s REST answers',
  async (order) => {
    const { api, m, socket, channel, selected } = await roomSeventeen(order);
    try {
      const room = api.chats[selected]!;
      await act(() => Promise.resolve(socket.drop()));
      await settle(500);
      expect(socket.held()).toEqual([]);
      const fresh = said('gap-post', 'p-bo', '2026-10-03T12:00:00.000Z');
      room.messages.push(fresh);
      Object.assign(room.view, { unread: 2, lastMessageAt: fresh.at });
      expect(m.text()).not.toContain(fresh.body);
      await settle(1100);
      expect(socket.held()).toContain(channel);
      await settle(2100);
      both(m, fresh.body);
      expect(m.host.querySelector(badge)?.textContent).toBe('2');
      expect(m.host.querySelector(composer)).toHaveProperty('value', 'Unsent from Team');
      expectReads(api, except(api, DIRECT), 1);

      // A distinct edit leaves the list timestamp unchanged and still needs a read.
      api.reads.length = 0;
      fresh.body = 'Edited after recovery';
      socket.broadcast(channel, 'changed');
      await settle(3100);
      both(m, fresh.body);
      expectReads(api, [selected]);
      expect(api.sent).toEqual([]);
    } finally {
      await m.unmount();
      await settle(1000);
      expect(socket.held()).toEqual([]);
    }
  },
);

it('Chat and Team share one recovery for a dropped edit and a post during disconnection in room 17', async () => {
  const { api, m, socket, channel } = await roomSeventeen();
  const room = api.chats[GROUP]!;
  room.messages[0]!.body = 'Edited while connected';
  room.messages[0]!.reactions = [{ emoji: '🚀', count: 2, mine: false }];
  socket.dropping = true;
  socket.broadcast(channel, 'changed');
  socket.dropping = false;
  await settle(23_000);
  expect(api.reads).toEqual([]);
  both(m, 'words g1');
  await settle(3000);
  both(m, 'Edited while connected');
  expect(m.find('.chat-page [aria-label="Rocket: 2"]')).not.toBeNull();
  expectReads(api, except(api, DIRECT));

  api.reads.length = 0;
  socket.drop();
  expect(socket.held()).toEqual([]);
  const fresh = said('after-drop', 'p-bo', '2026-10-03T12:00:00.000Z');
  room.messages.push(fresh);
  Object.assign(room.view, { unread: 2, lastMessageAt: fresh.at });
  expect(m.text()).not.toContain(fresh.body);
  await settle(12_000);
  expect(socket.held()).toContain(channel);
  both(m, fresh.body);
  expect(m.host.querySelector(badge)?.textContent).toBe('2');
  expectReads(api, except(api, DIRECT), 1);
  expect(m.host.querySelector(composer)).toHaveProperty('value', 'Unsent from Team');
  expect(api.sent).toEqual([]);
  await m.unmount();
  await settle(1000);
  expect(socket.held()).toEqual([]);
});

function shared(
  client: OperationsClient,
  selected: string,
  panel: string,
  storage: Storage | null = null,
) {
  const props = { client, grantKey: 'alpha:me:0', storage };
  return (
    <ChatListProvider client={client} grantKey={props.grantKey}>
      <ChatScreen {...props} address={`/chat?conversation=${selected}`} navigate={() => {}} />
      <TeamScreen {...props} address={`/team?conversation=${panel}`} />
    </ChatListProvider>
  );
}

async function oldReceipts() {
  const api = heldServer();
  const group = api.chats[GROUP]!;
  Object.assign(group.view, { joinedAt: '2026-10-01T06:00:00.000Z', lastRead: null, unread: 1 });
  const original = { ...group.view };
  const m = await mount(shared(api.client, GROUP, GROUP));
  await settle();
  await settle();
  both(m, 'words g1');
  api.settings.holdCommands = true;
  api.settings.reply = 'lose';
  await m.click('.chat-page .feed');
  await m.click('.tmc__conv .tmc__scroll');
  await settle();
  expect(api.heldCount()).toBe(2);
  expect(api.sent.map((one) => one.at)).toEqual(['/chat/mark_read', '/chat/mark_read']);
  await act(() => api.letGo());
  expect(m.text()).toContain(lost);
  return { api, m, group, original };
}

it('removal retires visible and pending receipts in both views before a fresh membership', async () => {
  const { api, m, group, original } = await oldReceipts();
  group.view = {
    ...original,
    members: [],
    joinedAt: null,
    name: null,
    canManage: false,
    lastMessageAt: null,
    unread: 0,
  };
  group.messages = [];
  await act(() => api.signal('conversation', 'board'));
  await settle();
  await settle();
  expect(m.host.querySelector(team)?.textContent).toContain('You left this group.');
  expect(m.host.querySelector(chat)?.textContent).toContain('You left this channel.');
  expect(m.host.querySelector(composer)).toBeNull();
  expect(m.find('.chat-page textarea')).toBeNull();
  expect(m.host.querySelector(badge)).toBeNull();
  expect(m.text()).not.toContain(lost);
  expect(m.text()).not.toContain('words g1');

  const fresh = said('rejoined', 'p-bo', '2026-10-03T12:00:00.000Z');
  group.view = { ...original, joinedAt: '2026-10-03T11:00:00.000Z', lastMessageAt: fresh.at };
  group.messages = [said('while-away', 'p-cy', '2026-10-02T12:00:00.000Z'), fresh];
  await act(() => api.signal('conversation', 'board'));
  await settle();
  await settle();
  both(m, fresh.body);
  expect(m.text()).not.toContain('words while-away');
  expect(m.host.querySelector(badge)?.textContent).toBe('1');
  await act(() => api.letGo());
  expect(api.heldCount()).toBe(0);
  expect(m.text()).not.toContain(lost);
  expect(api.sent).toHaveLength(2);
  api.settings.holdCommands = false;
  api.settings.reply = 'answer';
  await m.click('.tmc__conv .tmc__scroll');
  await settle();
  await settle();
  expect(api.sent).toHaveLength(3);
  expect(api.sent[2]?.body).toMatchObject({ conversationId: GROUP, upTo: fresh.at });
  expect(api.sent[2]?.body['operationId']).not.toBe(api.sent[1]?.body['operationId']);
  expect(m.host.querySelector(badge)).toBeNull();
});

async function unansweredInTeam() {
  const api = server();
  const direct = api.chats[DIRECT]!.view;
  Object.assign(direct, { lastRead: direct['lastMessageAt'], unread: 0 });
  const m = await mount(shared(api.client, DIRECT, DIRECT, window.sessionStorage));
  await settle();
  await settle();
  api.state.unanswered = 'after';
  await m.type(composer, 'Single copy');
  await m.click('.tmc__conv .composer button[type="submit"]');
  await settle();
  expect([...api.posted.values()]).toEqual(['Single copy']);
  expect(m.find('.chat-page [data-unsent-words]')?.textContent).toBe('Single copy');
  api.state.unanswered = null;
  return { api, m };
}

it('one Team send survives a Chat refusal, a successful group receipt and a Chat resend', async () => {
  const { api, m } = await unansweredInTeam();
  const replay = '.chat-page [data-unsent-resend]';
  api.state.refuse = { refused: true, code: 'NOT_FOUND', names: [], fixes: ['Check delivery.'] };
  await m.click(replay);
  await settle();
  expect(m.text()).toContain('Check delivery.');
  expect(m.host.querySelector(replay)).not.toBeNull();
  expect(m.find('[data-unsent-edit]:enabled')).toBeNull();
  api.state.refuse = null;
  await m.render(shared(api.client, GROUP, DIRECT, window.sessionStorage));
  await settle();
  await m.click('.chat-page .feed');
  await settle();
  await settle();
  expect(m.host.querySelector(badge)).toBeNull();
  expect(m.text()).toContain('Check delivery.');
  await m.render(shared(api.client, DIRECT, DIRECT, window.sessionStorage));
  await settle();
  await m.click(replay);
  await settle();
  await settle();
  expect(m.find('[data-unsent-words]')).toBeNull();
  expect(m.text()).not.toContain('Check delivery.');
  const send = api.sent[0];
  expect(send?.body).toMatchObject({
    teammateId: 'p-bo',
    body: 'Single copy',
    operationId: expect.any(String),
  });
  expect(api.sent).toEqual([
    send,
    send,
    { at: '/chat/mark_read', body: expect.objectContaining({ conversationId: GROUP }) },
    send,
  ]);
  expect(send?.at).toBe('/chat/send_direct');
  expect([...api.posted.values()]).toEqual(['Single copy']);
});
