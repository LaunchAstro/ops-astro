// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { ChatScreen } from '../../apps/web/src/screens/Chat.tsx';
import { ChatListProvider } from '../../apps/web/src/screens/team/chat-list.tsx';
import { ChatRail } from '../../apps/web/src/screens/team/chat-rail.tsx';
import { ChatOutbox } from '../../apps/web/src/screens/team/outbox.ts';
import { mount } from '../surfaces/mount.tsx';
import { GROUP, server } from '../surfaces/team-chat-stand-in.ts';
import { store } from './draft-support.tsx';

const tick = async () => {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 5);
    });
  });
};
async function ready(m: Awaited<ReturnType<typeof mount>>, selector: string) {
  await vi.waitFor(async () => {
    await tick();
    expect(m.host.querySelector(selector)).not.toBeNull();
  });
}

it('the rail asks only for the conversation list and shares it with the page', async () => {
  const s = server();
  const rail = <ChatRail client={s.client} grantKey="alpha:me" here="/chat" navigate={() => {}} />;
  const m = await mount(
    <ChatListProvider client={s.client} grantKey="alpha:me">
      {rail}
    </ChatListProvider>,
  );
  // The team's names are asked once the list shows a direct conversation to name.
  await ready(m, '.chat-rail');
  expect(s.reads).toEqual(['conversations']);
  expect(m.text()).toContain('Channels');
  expect(m.text()).toContain('Direct messages');
  expect(m.find('.is-unread .cbadge--plain')?.textContent).toBe('1');
  expect(m.find('a[href*="conversation="]')?.getAttribute('href')).toContain('/chat?conversation=');
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  await m.render(
    <ChatListProvider client={s.client} grantKey="alpha:me">
      {rail}
      <ChatScreen
        client={s.client}
        grantKey="alpha:me"
        storage={null}
        address={`/chat?conversation=${GROUP}`}
        navigate={() => {}}
      />
    </ChatListProvider>,
  );
  await ready(m, '.chat-page .chead__name');
  expect(s.reads.filter((one) => one === 'conversations')).toHaveLength(1);
  expect(m.find('.chat-page .chead__name')?.textContent).toBe('Shoot crew');
});

it('picked mentions survive an unanswered send, a reload and a retry with the same operation id', async () => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  const s = server();
  s.state.unanswered = 'before';
  const storage = store();
  const page = (
    <ChatScreen
      client={s.client}
      grantKey="alpha:me"
      storage={storage}
      address={`/chat?conversation=${GROUP}`}
      navigate={() => {}}
    />
  );
  const m = await mount(page);
  await tick();
  await ready(m, 'textarea');
  await m.type('textarea', '@Bo');
  await m.click('[role="option"]');
  await m.type('textarea', '@Bo Reyes please review');
  await m.click('button[type="submit"]');
  await tick();
  const first = s.sent.find((one) => one.at === '/chat/send_group');
  expect(first?.body['mentions']).toEqual(['p-bo']);
  const id = first?.body['operationId'];
  expect(typeof id).toBe('string');
  await m.unmount();
  const again = await mount(page);
  await tick();
  await ready(again, '[data-unsent]');
  expect(again.text()).toContain('@Bo Reyes please review');
  s.state.unanswered = null;
  await again.click('[data-unsent-resend]');
  await tick();
  const sends = s.sent.filter((one) => one.at === '/chat/send_group');
  expect(sends).toHaveLength(2);
  expect(sends[1]?.body).toMatchObject({
    operationId: id,
    mentions: ['p-bo'],
    body: '@Bo Reyes please review',
  });
  expect(again.find('[data-unsent]')).toBeNull();
});

it('a malformed stored mention list is never submitted on retry', () => {
  const storage = store();
  storage.setItem(
    'ops-astro.chat-unsent',
    JSON.stringify({
      version: 1,
      owner: 'alpha:me',
      entries: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          to: GROUP,
          kind: 'group',
          body: 'hello',
          state: 'unanswered',
          mentions: [7],
        },
      ],
    }),
  );
  expect(new ChatOutbox('alpha:me', storage).snapshot()).toEqual([]);
});

it('an unavailable list refresh keeps the composer, while a refused refresh withdraws it', async () => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  const s = server();
  const m = await mount(
    <ChatListProvider client={s.client} grantKey="alpha:me">
      <ChatScreen
        client={s.client}
        grantKey="alpha:me"
        storage={null}
        address={`/chat?conversation=${GROUP}`}
        navigate={() => {}}
      />
    </ChatListProvider>,
  );
  await ready(m, 'textarea');
  await m.type('textarea', 'Keep these unsent words');
  const read = vi.spyOn(s.client, 'read');
  read.mockResolvedValueOnce({ unavailable: true, because: 'Connection interrupted.' });
  await act(() => {
    s.send('resync', 'board');
  });
  await tick();
  expect(m.find('textarea')).toHaveProperty('value', 'Keep these unsent words');
  let deny: (() => void) | undefined;
  read.mockReturnValueOnce(
    new Promise((resolve) => {
      deny = () => resolve({ refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] });
    }),
  );
  await act(() => {
    s.send('resync', 'board');
  });
  await tick();
  expect(m.find('textarea')).toHaveProperty('value', 'Keep these unsent words');
  await act(() => {
    deny?.();
  });
  expect(m.find('textarea')).toBeNull();
  read.mockRestore();
});
