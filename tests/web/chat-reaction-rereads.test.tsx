// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #3199 review findings 2 and 3: a reaction rereads only its own conversation,
// an unchanged list rereads no conversation, and the 30-second reread of
// followed conversations shows other people's reactions.
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatScreen } from '../../apps/web/src/screens/Chat.tsx';
import { ChatListProvider } from '../../apps/web/src/screens/team/chat-list.tsx';
import { mount } from '../surfaces/mount.tsx';
import { DIRECT, GROUP, server } from '../surfaces/team-chat-stand-in.ts';

const tick = async () => {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 5);
    });
  });
};
const settle = async () => {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 40);
    });
  });
};

Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
  configurable: true,
  value: vi.fn(),
});
HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
HTMLDialogElement.prototype.close = function () {
  this.open = false;
};
afterEach(() => {
  vi.useRealTimers();
});

async function open(s: ReturnType<typeof server>) {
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
  await vi.waitFor(async () => {
    await tick();
    expect(m.host.querySelector('[aria-label="Add reaction"]')).not.toBeNull();
  });
  await settle();
  return m;
}

it('a reaction rereads only its own conversation, and the list refresh after it rereads none', async () => {
  const s = server();
  const m = await open(s);
  s.reads.length = 0;
  const first = s.chats[GROUP]?.messages[0];
  if (first !== undefined) first.reactions = [{ emoji: '❤️', count: 1, mine: true }];
  await m.click('[aria-label="Add reaction"]');
  await m.click('[aria-label="Heart"]');
  await settle();
  expect(s.sent.filter((one) => one.at === '/chat/react')).toHaveLength(1);
  expect(s.reads.filter((one) => one.startsWith('messages'))).toEqual([`messages ${GROUP}`]);
  expect(m.find('[aria-label="Heart: 1"]')?.getAttribute('aria-pressed')).toBe('true');
});

it('the 30-second reread of followed conversations shows another reader’s reaction', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const s = server();
  const m = await open(s);
  expect(m.find('[aria-label="Rocket: 2"]')).toBeNull();
  const first = s.chats[GROUP]?.messages[0];
  if (first !== undefined) first.reactions = [{ emoji: '🚀', count: 2, mine: false }];
  s.reads.length = 0;
  await act(() => {
    vi.advanceTimersByTime(30_000);
  });
  await settle();
  expect(s.reads.filter((one) => one.startsWith('messages')).toSorted()).toEqual(
    [`messages ${DIRECT}`, `messages ${GROUP}`].toSorted(),
  );
  expect(m.find('[aria-label="Rocket: 2"]')?.getAttribute('aria-pressed')).toBe('false');
});
