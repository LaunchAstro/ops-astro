// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { ChatScreen } from '../../apps/web/src/screens/Chat.tsx';
import { TeamScreen } from '../../apps/web/src/screens/Team.tsx';
import { ChatListProvider } from '../../apps/web/src/screens/team/chat-list.tsx';
import { mount } from '../surfaces/mount.tsx';
import { GROUP, seventeenRooms, type server } from '../surfaces/team-chat-stand-in.ts';
import { HOSTED_TIMERS } from '../support/hosted-live.ts';

export async function elapse(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

// The stand-in answers on the next turn. A list answer can request messages in its effect.
export async function settle(ms = 1) {
  await elapse(ms);
  await elapse(1);
}

beforeEach(() => {
  vi.useFakeTimers(HOSTED_TIMERS);
});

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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type StandIn = ReturnType<typeof server>;

interface OpenScreens {
  chat?: string;
  team?: string;
  reader?: string;
  standalone?: boolean;
}

export function screens({ client }: StandIn, options: OpenScreens) {
  const props = { client, grantKey: options.reader ?? 'alpha:me' };
  const children = (
    <>
      {options.chat && (
        <ChatScreen
          {...props}
          storage={null}
          navigate={() => {}}
          address={`/chat?conversation=${options.chat}`}
        />
      )}
      {options.team !== undefined && (
        <TeamScreen {...props} address={`/team?conversation=${options.team}`} />
      )}
    </>
  );
  return options.standalone ? children : <ChatListProvider {...props}>{children}</ChatListProvider>;
}

export function followed(s: StandIn) {
  const last = s.joins.at(-1);
  if (!last) throw new Error('No stream joined');
  return new URL(last, 'https://ops.example').searchParams
    .getAll('topic')
    .filter((topic) => topic.startsWith('conversation:'));
}

export async function open(s: StandIn, options: OpenScreens) {
  const m = await mount(screens(s, options));
  await settle();
  if (options.standalone) await settle();
  if (options.chat) expect(m.find('[aria-label="Add reaction"]')).not.toBeNull();
  return m;
}

export function expectReads(s: StandIn, ids: readonly string[], lists = 0) {
  const expected = [
    ...Array.from({ length: lists }, () => 'conversations'),
    ...ids.map((id) => `messages ${id}`),
  ];
  expect(s.reads.toSorted()).toEqual(expected.toSorted());
}

export function except(s: StandIn, omitted: string) {
  return Object.keys(s.chats).filter((id) => id !== omitted);
}

export function delayedRoom(s = seventeenRooms(), endpoint = '/chat/messages') {
  let delay = false;
  let release: (() => void) | undefined;
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const answer = await s.fetch(url, init);
    if (delay && String(url).endsWith(endpoint) && String(init?.body).includes(GROUP)) {
      delay = false;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    return answer;
  };
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  return {
    ...s,
    client,
    hold: () => {
      delay = true;
    },
    release: () => {
      if (!release) throw new Error('No held answer');
      release();
    },
  };
}
