// SPDX-License-Identifier: AGPL-3.0-only
// #1277. Keep individual SDK callbacks so a case can deliver an old reply
// after the hub has replaced a channel with another of the same name.

import { act } from 'react';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { hubOf } from '../../apps/web/src/data/live.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { ChatListProvider, useChatList } from '../../apps/web/src/screens/team/chat-list.tsx';
import type {
  ChatConversationsResult,
  ChatMessagesResult,
} from '../../packages/core-wire/src/index.ts';
import { HOSTED_TIMERS, hostedLive } from '../support/hosted-live.ts';
import { mount } from './mount.tsx';

const person = '11111111-1111-4111-8111-111111111111';
export const first = 'conversation:55555555-5555-4555-8555-555555555555';
export const second = 'conversation:66666666-6666-4666-8666-666666666666';
export const personal = `person:${person}`;
export const common = ['board', personal, 'settings'];

type Broadcast = { event: string; payload: { r: string } };
interface Channel {
  status(value: string): void;
  send(message: Broadcast): void;
}
const channels = new Map<string, Channel>();
const stops = new Set<() => void>();
let closeView: (() => Promise<void>) | undefined;
let unexpected = 0;

vi.mock('@supabase/realtime-js', () => ({
  RealtimeClient: class {
    setAuth() {
      return Promise.resolve();
    }

    channel(topic: string) {
      let send: Channel['send'] | undefined;
      return {
        topic,
        on(_kind: string, _filter: unknown, callback: Channel['send']) {
          send = callback;
        },
        subscribe(status: Channel['status']) {
          if (!send) throw new Error('Missing broadcast callback');
          channels.set(topic, { status, send });
        },
      };
    }

    removeChannel(channel: { topic: string }) {
      channels.delete(channel.topic);
      return Promise.resolve('ok');
    }

    removeAllChannels() {
      channels.clear();
      return Promise.resolve([]);
    }

    disconnect() {
      return Promise.resolve();
    }
  },
}));

function rejectUnexpected(): never {
  unexpected += 1;
  throw new Error('Unexpected transport or request');
}

beforeEach(() => {
  unexpected = 0;
  vi.useFakeTimers(HOSTED_TIMERS);
  vi.setSystemTime(0);
  vi.stubGlobal('WebSocket', vi.fn(rejectUnexpected));
  vi.stubGlobal('fetch', rejectUnexpected);
});

afterEach(async () => {
  try {
    for (const stop of stops) stop();
    stops.clear();
    await closeView?.();
    closeView = undefined;
    await vi.advanceTimersByTimeAsync(0);
    expect(unexpected).toBe(0);
    expect(channels.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

export async function at(ms: number, event?: () => void) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms - Date.now());
    event?.();
    await vi.advanceTimersByTimeAsync(0);
  });
}

function Unread() {
  const rows = useChatList()?.listed;
  if (rows === undefined || rows === null || rows === 'none') return <output>waiting</output>;
  return <output>{rows.reduce((total, row) => total + row.unread, 0)}</output>;
}

interface Counts {
  unread: number;
  otherUnread: number;
}

function conversations(rooms: readonly string[], counts: Counts): ChatConversationsResult {
  return {
    ok: true,
    conversations: rooms.map((room) => ({
      conversationId: room.slice('conversation:'.length),
      kind: 'group',
      name: room === first ? 'First' : 'Second',
      members: [person, '22222222-2222-4222-8222-222222222222'],
      joinedAt: new Date(0).toISOString(),
      lastRead: null,
      lastMessageAt: new Date().toISOString(),
      unread: room === first ? counts.unread : counts.otherUnread,
      canManage: false,
    })),
  };
}

function inbox(rooms: string[]) {
  const reads: number[] = [];
  const history: [string, number][] = [];
  const state = { unread: 1, otherUnread: 0, pauseNext: false };
  let release: (() => void) | undefined;
  function rest(url: string, init?: RequestInit) {
    if (init?.method !== 'POST' || String(init.body).includes('"operationId"')) rejectUnexpected();
    if (url === '/api/b/alpha/chat/messages') {
      const { conversationId } = JSON.parse(String(init.body)) as { conversationId: string };
      history.push([`conversation:${conversationId}`, Date.now()]);
      const body: ChatMessagesResult = { ok: true, conversationId, lastRead: null, messages: [] };
      return Response.json(body);
    }
    if (url !== '/api/b/alpha/chat/conversations' || init.body !== '{}') rejectUnexpected();
    reads.push(Date.now());
    const snapshot = Response.json(conversations(rooms, state));
    if (!state.pauseNext) return snapshot;
    state.pauseNext = false;
    return new Promise<Response>((resolve) => {
      release = () => resolve(snapshot);
    });
  }
  function resume() {
    if (!release) throw new Error('No pending list read');
    release();
    release = undefined;
  }
  return { reads, history, state, resume, rest };
}

function follow(client: OperationsClient, room: string) {
  const conversationId = room.slice('conversation:'.length);
  const stop = hubOf(client).follow(room, () => {
    void client.read<ChatMessagesResult>('chat.messages', { conversationId });
  });
  stops.add(stop);
  return () => {
    stops.delete(stop);
    stop();
  };
}

function deployment(rooms: string[]) {
  const { rest, ...list } = inbox(rooms);
  const hosted = hostedLive({
    businessKey: 'alpha',
    businessId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    personId: person,
    rest,
  });
  const syncRooms = () => {
    hosted.boardAlso.splice(
      0,
      hosted.boardAlso.length,
      ...rooms.map((room) => hosted.channel(room)),
    );
  };
  syncRooms();
  const channel = (topic: string) => {
    const current = channels.get(hosted.channel(topic));
    if (!current) throw new Error(`Missing channel for ${topic}`);
    return current;
  };
  const join = (...topics: string[]) => {
    for (const topic of topics) channel(topic).status('SUBSCRIBED');
  };
  const signal = (topic: string, event = 'changed') => {
    channel(topic).send({ event, payload: { r: String(Date.now()) } });
  };
  const replaceRooms = (...names: string[]) => {
    const event = names.length > rooms.length ? 'joined' : 'access';
    rooms.splice(0, rooms.length, ...names);
    syncRooms();
    signal(personal, event);
  };
  return { ...list, hosted, replaceRooms, channel, join, signal };
}

export async function chatTab(...rooms: string[]) {
  const page = deployment(rooms);
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: page.hosted.fetch,
  });
  const view = await mount(
    <ChatListProvider client={client} grantKey="alpha:reader">
      <Unread />
    </ChatListProvider>,
  );
  closeView = view.unmount;
  await at(0);
  expect(view.text()).toBe('1');
  expect(page.hosted.mints).toEqual([['board']]);
  return {
    ...page,
    follow: (room: string) => follow(client, room),
    shown: view.text,
    close: view.unmount,
  };
}
