// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act, useState } from 'react';
import { expect, it, vi } from 'vitest';
import { Shell } from '../../packages/ui/src/index.ts';
import { ChatScreen } from '../../apps/web/src/screens/Chat.tsx';
import { ChatListProvider } from '../../apps/web/src/screens/team/chat-list.tsx';
import { ChatRail } from '../../apps/web/src/screens/team/chat-rail.tsx';
import { mount } from '../surfaces/mount.tsx';
import { DIRECT, GROUP, server } from '../surfaces/team-chat-stand-in.ts';
import { delayedRoom, settle } from './chat-live-fixture.tsx';

type Client = ReturnType<typeof server>['client'];

function ReplyRooms({ client, grantKey = 'alpha:me' }: { client: Client; grantKey?: string }) {
  const [address, navigate] = useState(`/chat?conversation=${GROUP}`);
  const shared = { client, grantKey, navigate };
  return (
    <ChatListProvider client={client} grantKey={shared.grantKey}>
      <Shell
        face="agency"
        rail={[]}
        here={address}
        title="Chat"
        build={null}
        dock={null}
        railExtra={<ChatRail {...shared} here={address} />}
        onNavigate={navigate}
      >
        <ChatScreen {...shared} storage={null} address={address} />
      </Shell>
    </ChatListProvider>
  );
}

const replyField = '.chat-thread textarea';
const firstRoot = '[data-thread-root="g1"]';
const backToRoom = '[aria-label="Back to conversation"]';
const sendReply = '.chat-thread button[type="submit"]';

async function openReplies() {
  const s = delayedRoom(server(), '/chat/send_group');
  for (const { view } of Object.values(s.chats)) {
    view['lastRead'] = view['lastMessageAt'];
    view['unread'] = 0;
  }
  const group = s.chats[GROUP];
  if (!group) throw new Error('Missing group');
  const writes = vi.spyOn(s.client, 'mutate');
  const m = await mount(<ReplyRooms client={s.client} />);
  await settle();
  await settle();
  expect(m.find('[data-message="g1"]')).not.toBeNull();
  return { m, s, group, writes };
}

it('keeps a second unsent reply through Back and a delayed refusal of the first', async () => {
  const { m, writes, s } = await openReplies();
  s.state.refuse = { refused: true, code: 'FIELD_VALUE_INVALID', names: ['body'], fixes: [] };
  s.hold();
  await m.type('.chat-main textarea', 'Room draft');
  await m.click(firstRoot);
  await m.type(replyField, 'First reply');
  await m.click(sendReply);
  expect(writes.mock.calls[0]?.slice(0, 2)).toMatchObject([
    'chat.send_group',
    { conversationId: GROUP, parentId: 'g1', body: 'First reply' },
  ]);
  await m.type(replyField, 'Second reply');
  expect(m.host.querySelector(replyField)).toHaveProperty('value', 'Second reply');
  await m.click(backToRoom);
  expect(m.host.querySelector(replyField)).toBeNull();
  await m.click(firstRoot);
  await settle();
  expect(m.find('.chat-thread [data-unsent="sending"] [data-unsent-words]')?.textContent).toBe(
    'First reply',
  );
  const reopened = m.host.querySelector<HTMLTextAreaElement>(replyField)?.value;
  await m.type(replyField, 'Still composing');
  await act(s.release);
  await settle();
  expect(m.find('.chat-thread [data-unsent="refused"] [data-unsent-words]')?.textContent).toBe(
    'First reply',
  );
  expect(m.find('.chat-main [data-unsent]')).toBeNull();
  expect(m.find('.chat-main textarea')).toHaveProperty('value', 'Room draft');
  expect(m.host.querySelector(replyField)).toHaveProperty('value', 'Still composing');
  expect(writes).toHaveBeenCalledTimes(1);
  expect(reopened).toBe('Second reply');
  expect(s.posted.size).toBe(0);
});

it('keeps a picked mention through Back and a late delivery, sending only on submit', async () => {
  const { m, s, writes } = await openReplies();
  s.hold();
  await m.click(firstRoot);
  await m.type(replyField, 'First reply');
  await m.click(sendReply);
  await m.type(replyField, '@Cy Tran and @Bo');
  await m.click('.chat-thread [role="option"]');
  await m.click(backToRoom);
  await m.click(firstRoot);
  expect(m.host.querySelector(replyField)).toHaveProperty('value', '@Cy Tran and @Bo Reyes ');
  const second = '@Cy Tran and @Bo Reyes tomorrow';
  await m.type(replyField, second);
  await settle();
  expect(writes).toHaveBeenCalledTimes(1);
  expect(m.find('.chat-thread [data-unsent="sending"]')).not.toBeNull();
  await act(s.release);
  await settle();
  expect(m.find('.chat-thread [data-unsent]')).toBeNull();
  expect(m.host.querySelector(replyField)).toHaveProperty('value', second);
  await m.click(sendReply);
  await settle();
  await m.click(backToRoom);
  await m.click(firstRoot);
  expect(m.host.querySelector(replyField)).toHaveProperty('value', '');
  expect(writes).toHaveBeenCalledTimes(2);
  expect(s.sent[1]).toMatchObject({
    at: '/chat/send_group',
    body: { conversationId: GROUP, parentId: 'g1', body: second, mentions: ['p-bo'] },
  });
  expect([...s.posted.values()]).toEqual(['First reply', second]);
});

it('separates replies by root and room and retires the old reader’s edits', async () => {
  const { m, s, writes } = await openReplies();
  await m.click(firstRoot);
  await m.type(replyField, 'For the group');
  await m.click(backToRoom);
  await m.click(`.chat-rail a[href$="${DIRECT}"]`);
  await settle();
  await m.click('[data-thread-root="m1"]');
  expect(m.host.querySelector(replyField)).toHaveProperty('value', '');
  await m.type(replyField, 'First direct');
  await m.click(backToRoom);
  await m.click('[data-thread-root="m2"]');
  expect(m.host.querySelector(replyField)).toHaveProperty('value', '');
  await m.type(replyField, 'Second direct');
  await m.click(backToRoom);
  await m.click('[data-thread-root="m1"]');
  expect(m.host.querySelector(replyField)).toHaveProperty('value', 'First direct');
  await m.click(backToRoom);
  await m.click(`.chat-rail a[href$="${GROUP}"]`);
  await settle();
  await m.click(firstRoot);
  expect(m.host.querySelector(replyField)).toHaveProperty('value', 'For the group');
  await m.render(<ReplyRooms client={s.client} grantKey="beta:other" />);
  await settle();
  await settle();
  expect(m.host.querySelector(replyField)).toHaveProperty('value', '');
  await m.render(<ReplyRooms client={s.client} />);
  await settle();
  await settle();
  expect(m.host.querySelector(replyField)).toHaveProperty('value', '');
  expect(writes).not.toHaveBeenCalled();
});

it('retires a reply when a new membership can see the same root', async () => {
  const { m, s, group, writes } = await openReplies();
  await m.click(firstRoot);
  await m.type(replyField, 'From the first membership');
  group.view['joinedAt'] = '2026-10-01T06:00:00.000Z';
  s.send('conversation', 'board');
  await settle();
  expect(m.host.querySelector(replyField)).toHaveProperty('value', '');
  await m.click(backToRoom);
  await m.click(firstRoot);
  expect(m.host.querySelector(replyField)).toHaveProperty('value', '');
  expect(writes).not.toHaveBeenCalled();
});

it('keeps an edited refusal attached to its outbox entry through Back', async () => {
  const { m, s, writes } = await openReplies();
  s.state.refuse = { refused: true, code: 'FIELD_VALUE_INVALID', names: ['body'], fixes: [] };
  await m.click(firstRoot);
  await m.type(replyField, '@Bo');
  await m.click('.chat-thread [role="option"]');
  await m.click(sendReply);
  await settle();
  await m.click('.chat-thread [data-unsent-edit]');
  const body = '@Bo Reyes corrected';
  await m.type(replyField, body);
  await m.click(backToRoom);
  await m.click(firstRoot);
  expect(m.host.querySelector(replyField)).toHaveProperty('value', body);
  expect(m.find('[data-unsent]')).toBeNull();
  expect(writes).toHaveBeenCalledTimes(1);
  s.state.refuse = null;
  await m.click(sendReply);
  await settle();
  expect(writes).toHaveBeenCalledTimes(2);
  expect(s.sent[1]).toMatchObject({
    at: '/chat/send_group',
    body: { conversationId: GROUP, parentId: 'g1', body, mentions: ['p-bo'] },
  });
  expect(m.find('[data-unsent]')).toBeNull();
  expect([...s.posted.values()]).toEqual([body]);
});

it('forgets an absent root even when its room remains open', async () => {
  const { m, s, group, writes } = await openReplies();
  await m.click(firstRoot);
  await m.type(replyField, 'Only while readable');
  const root = group.messages.pop();
  if (!root) throw new Error('Missing root');
  s.send('invalidate', `conversation:${GROUP}`);
  await settle();
  expect(m.host.querySelector(replyField)).toBeNull();
  group.messages.push(root);
  s.send('invalidate', `conversation:${GROUP}`);
  await settle();
  expect(m.host.querySelector(replyField)).toHaveProperty('value', '');
  expect(writes).not.toHaveBeenCalled();
});
