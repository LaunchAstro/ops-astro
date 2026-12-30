// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #4057: in the sidebar and on the dock's Team tab a number says somebody
// named the reader and counts how often, a dot says something is new, and
// each is said in words. Reading in one tab clears the marks in the others.

import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { Dock } from '../../packages/ui/src/index.ts';
import type { ChatConversationView } from '../../packages/core-wire/src/index.ts';
import { useTeamWaiting } from '../../apps/web/src/data/dock-counts.ts';
import { hearRead, sayRead } from '../../apps/web/src/data/read-elsewhere.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { ChatListProvider } from '../../apps/web/src/screens/team/chat-list.tsx';
import { ChatRail } from '../../apps/web/src/screens/team/chat-rail.tsx';
import { mount, settle } from '../surfaces/mount.tsx';

const session = { portal: null, businessKey: 'alpha', email: 'ana@example.test' };
const NOBODY = { unread: 0, mentions: 0 };

function channel(
  name: string,
  waits: Pick<ChatConversationView, 'unread' | 'mentions'>,
  members: readonly string[] = ['p-me', 'p-bo'],
): ChatConversationView {
  return {
    conversationId: `c-${name}`,
    kind: 'channel',
    name,
    members,
    joinedAt: '2026-10-01T09:00:00.000Z',
    lastRead: null,
    lastMessageAt: '2026-10-01T10:00:00.000Z',
    canManage: false,
    ...waits,
  };
}

function server(first: readonly ChatConversationView[]) {
  const state = { conversations: first, asked: 0 };
  const fetch: typeof globalThis.fetch = (input) => {
    const url = String(input);
    if (url.endsWith('/chat/conversations')) {
      state.asked += 1;
      return Promise.resolve(Response.json({ ok: true, conversations: state.conversations }));
    }
    return new Promise<Response>(() => {});
  };
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  return { client, state };
}

function TeamTab({ client }: { readonly client: OperationsClient }) {
  const waiting = useTeamWaiting(client, session, true) ?? undefined;
  return (
    <Dock
      tabs={[{ id: 'team', label: 'Team', count: null, waiting, open: false }]}
      panels={[]}
      onTab={vi.fn()}
      onClose={vi.fn()}
      onCloseAll={vi.fn()}
      onBack={vi.fn()}
      onForward={vi.fn()}
      onDoor={vi.fn()}
    />
  );
}

async function sidebar(conversations: readonly ChatConversationView[]) {
  const { client, state } = server(conversations);
  const props = { client, grantKey: 'alpha:ana', navigate: vi.fn() };
  const view = await mount(
    <>
      <ChatListProvider client={client} grantKey={props.grantKey}>
        <ChatRail {...props} here="/chat" />
      </ChatListProvider>
      <TeamTab client={client} />
    </>,
  );
  await settle();
  const row = (name: string) => {
    const link = view.find(`.chat-rail a[href$="c-${name}"]`);
    return {
      number: link?.querySelector('.cbadge')?.textContent ?? null,
      dot: link !== null && link.querySelector('.newdot') !== null,
      said: link?.getAttribute('aria-label') ?? null,
    };
  };
  const tab = () => ({
    number: view.find('.dock__tab .cbadge')?.textContent ?? null,
    dot: view.find('.dock__tab .newdot') !== null,
    said: view.find('.dock__tab')?.getAttribute('aria-label') ?? null,
  });
  return { state, row, tab };
}

it('three plain messages are a dot, and each mention is counted', async () => {
  const { row, tab } = await sidebar([
    channel('website', { unread: 3, mentions: 0 }),
    channel('named-once', { unread: 3, mentions: 1 }),
    channel('launch-week', { unread: 3, mentions: 2 }),
    channel('quiet', NOBODY),
  ]);
  expect(row('website')).toEqual({ number: null, dot: true, said: 'website, new messages' });
  expect(row('named-once')).toEqual({ number: '1', dot: false, said: 'named-once, 1 mention' });
  expect(row('launch-week')).toEqual({ number: '2', dot: false, said: 'launch-week, 2 mentions' });
  expect(row('quiet')).toEqual({ number: null, dot: false, said: null });
  expect(tab()).toEqual({ number: '3', dot: false, said: 'Open Team, 3 mentions' });
});

it('a mention in a thread still closed keeps its number with nothing else unread', async () => {
  const { row, tab } = await sidebar([channel('launch-week', { unread: 0, mentions: 1 })]);
  expect(row('launch-week')).toMatchObject({ number: '1', dot: false });
  expect(tab().number).toBe('1');
});

it('with no mention anywhere the Team tab is a dot, and with nothing new it is bare', async () => {
  const some = await sidebar([channel('website', { unread: 5, mentions: 0 })]);
  expect(some.tab()).toEqual({ number: null, dot: true, said: 'Open Team, new messages' });
  const none = await sidebar([channel('quiet', NOBODY)]);
  expect(none.tab()).toEqual({ number: null, dot: false, said: 'Open Team' });
});

it('a conversation the reader has left marks neither the sidebar nor the tab', async () => {
  const { row, tab } = await sidebar([channel('gone', { unread: 4, mentions: 2 }, [])]);
  expect(row('gone')).toEqual({ number: null, dot: false, said: null });
  expect(tab().said).toBe('Open Team');
});

it('a list from a server that sends no mentions still shows its dot', async () => {
  const { row } = await sidebar([channel('website', { unread: 1 })]);
  expect(row('website')).toMatchObject({ number: null, dot: true });
});

it('a read in another tab clears the marks here, without a reload', async () => {
  const { state, row, tab } = await sidebar([channel('website', { unread: 3, mentions: 0 })]);
  expect(row('website').dot).toBe(true);
  state.conversations = [channel('website', NOBODY)];
  const other = new BroadcastChannel('ops-astro.conversation-read');
  await act(async () => {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel takes no origin
    other.postMessage('another tab');
    await vi.waitFor(() => {
      expect(state.asked).toBeGreaterThan(1);
    });
  });
  other.close();
  await settle();
  expect(row('website').dot).toBe(false);
  expect(tab().said).toBe('Open Team');
});

it('a tab does not answer its own read, and tells the others nothing but that', async () => {
  const other = new BroadcastChannel('ops-astro.conversation-read');
  const told = vi.fn();
  other.addEventListener('message', (event) => {
    told(event.data);
  });
  const here = vi.fn();
  const stop = hearRead(here);
  sayRead();
  await vi.waitFor(() => {
    expect(told).toHaveBeenCalledOnce();
  });
  expect(told.mock.calls[0]?.[0]).toMatch(/^[0-9a-f-]{36}$/u);
  expect(here).not.toHaveBeenCalled();
  stop();
  other.close();
});
