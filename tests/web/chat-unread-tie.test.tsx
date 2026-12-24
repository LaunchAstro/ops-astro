// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { ChatConversationView, TeamListResult } from '../../packages/core-wire/src/index.ts';
import { useTeamUnread } from '../../apps/web/src/data/dock-counts.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { ChatScreen } from '../../apps/web/src/screens/Chat.tsx';
import { TeamScreen } from '../../apps/web/src/screens/Team.tsx';
import { ChatListProvider } from '../../apps/web/src/screens/team/chat-list.tsx';
import { ChatRail } from '../../apps/web/src/screens/team/chat-rail.tsx';
import { mount, settle } from '../surfaces/mount.tsx';
import { DIRECT, said } from '../surfaces/team-chat-stand-in.ts';

const first = '2026-10-01T10:00:00.000Z';
const tied = '2026-10-01T10:00:00.000002Z';
const later = '2026-10-01T10:00:00.001Z';
const session = { portal: null, businessKey: 'alpha', email: 'ana@example.test' };
const team: TeamListResult = {
  ok: true,
  you: 'p-me',
  people: [
    { personId: 'p-me', name: 'Ana Bell', availability: null },
    { personId: 'p-bo', name: 'Bo Reyes', availability: null },
  ],
};

// In a tie both messages carry the snapshot size. Only the list distinguishes one read from two.
const cases = [
  { name: 'one millisecond later', newest: later, lastRead: first, unread: 1, divider: 'm2' },
  { name: 'both tied posts read', newest: tied, lastRead: first, unread: 0, divider: null },
  { name: 'neither tied post read', newest: tied, lastRead: null, unread: 2, divider: 'm1' },
  { name: 'first tied post read', newest: tied, lastRead: first, unread: 1, divider: 'm2' },
];

type Case = (typeof cases)[number];

function listed(test: Case): ChatConversationView {
  return {
    conversationId: DIRECT,
    kind: 'direct',
    name: null,
    members: ['p-me', 'p-bo'],
    joinedAt: '2026-10-01T09:00:00.000Z',
    lastMessageAt: test.newest === tied ? first : later,
    lastRead: test.lastRead,
    unread: test.unread,
    canManage: false,
  };
}

function replies(test: Case, pending: boolean) {
  if (pending) {
    const view = { ...listed(test), lastMessageAt: first, unread: 0 };
    return { view, messages: [said('m1', 'p-bo', first)] };
  }
  const messages = [
    said('m1', 'p-bo', test.newest === tied ? tied : first),
    said('m2', 'p-bo', test.newest),
  ];
  return { view: listed(test), messages };
}

function events() {
  let current: ReadableStreamDefaultController<Uint8Array> | undefined;
  return {
    open: () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          current = controller;
        },
      });
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    },
    post: () => {
      if (current === undefined) throw new Error('No conversation stream');
      const frames = `event: invalidate\ndata: conversation:${DIRECT}\n\nevent: conversation\ndata: board\n\n`;
      current.enqueue(new TextEncoder().encode(frames));
    },
  };
}

function room(test: Case, pending = false) {
  const stream = events();
  const state = replies(test, pending);
  const arrive = () => {
    Object.assign(state, replies(test, false));
    stream.post();
  };
  const writes: unknown[] = [];
  const unexpected: string[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = String(input);
    if (url.includes('/live?')) return Promise.resolve(stream.open());
    const { view, messages } = state;
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (url.endsWith('/team/list')) return Promise.resolve(Response.json(team));
    if (url.endsWith('/chat/conversations')) {
      return Promise.resolve(Response.json({ ok: true, conversations: [view] }));
    }
    const { conversationId, upTo } = body;
    if (url.endsWith('/chat/messages') && conversationId === DIRECT) {
      const history = { ok: true, conversationId, lastRead: view.lastRead, messages };
      return Promise.resolve(Response.json(history));
    }
    if (url.endsWith('/chat/mark_read')) {
      writes.push({ conversationId, upTo });
      if (conversationId === DIRECT && upTo === test.newest) {
        state.view = { ...view, lastRead: view.lastMessageAt, unread: 0 };
      }
      return Promise.resolve(
        Response.json({ recordId: null, revision: null, detail: { conversationId } }),
      );
    }
    unexpected.push(url);
    throw new Error('Unexpected operation');
  };
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  return { client, writes, unexpected, arrive };
}

function Figure({ client }: { readonly client: OperationsClient }) {
  return <output>{useTeamUnread(client, session, true)}</output>;
}

function expectedWrites(test: Case) {
  return test.unread === 0 ? [] : [{ conversationId: DIRECT, upTo: test.newest }];
}

it.each(cases)('Team selects and marks only unread messages, $name', async (test) => {
  const { client, writes, unexpected } = room(test);
  const m = await mount(
    <>
      <Figure client={client} />
      <TeamScreen client={client} grantKey="alpha:ana" />
    </>,
  );
  await settle();
  const face = '[data-person="p-bo"] button.tmc__face';
  const badge = '[data-person="p-bo"] .cbadge';
  expect(m.find('output')?.textContent).toBe(String(test.unread));
  expect(writes).toEqual([]);
  const selected = m.host.querySelector(face)?.getAttribute('aria-pressed');
  const before = m.host.querySelector(badge)?.textContent ?? null;
  await m.click(face);
  await settle();
  expect(m.all('.tmc__conv [data-message]')).toHaveLength(2);
  expect(m.find('.tmc__conv [data-message="m2"]')).not.toBeNull();
  const after = m.host.querySelector(badge)?.textContent ?? null;
  const figure = m.find('output')?.textContent;
  expect({ selected, before, writes, after, figure, unexpected }).toEqual({
    selected: String(test.unread > 0),
    before: test.unread === 0 ? null : String(test.unread),
    writes: expectedWrites(test),
    after: null,
    figure: '0',
    unexpected: [],
  });
});

const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
});
afterAll(() => {
  if (scroll === undefined) Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  else Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll);
});

it.each(cases)(
  'Chat places New and clears the selected rail badge on click, $name',
  async (test) => {
    const pending = test.unread === 1;
    const { client, writes, unexpected, arrive } = room(test, pending);
    const address = `/chat?conversation=${DIRECT}`;
    const props = { client, grantKey: 'alpha:ana', navigate: vi.fn() };
    const m = await mount(
      <ChatListProvider client={client} grantKey={props.grantKey}>
        <ChatRail {...props} here={address} />
        <ChatScreen {...props} address={address} storage={null} />
      </ChatListProvider>,
    );
    await settle();
    const badge = '.chat-rail [aria-current="page"] .cbadge--plain';
    if (pending) {
      expect(m.all('.feed [data-message]').map((el) => el.id)).toEqual(['m1']);
      expect(m.host.querySelector(badge)).toBeNull();
      await act(async () => {
        arrive();
        await Promise.resolve();
      });
    }
    expect(m.find('.chat-rail [aria-current="page"] .crow__name')?.textContent).toBe('Bo Reyes');
    expect(m.all('.feed [data-message]').map((el) => el.id)).toEqual(['m1', 'm2']);
    expect(m.host.querySelector(badge)?.textContent ?? null).toBe(
      test.unread === 0 ? null : String(test.unread),
    );
    expect(writes).toEqual([]);
    const divider = m.find('.feed [aria-label="New"]')?.nextElementSibling?.id ?? null;
    await m.click('.chat-page .feed');
    await settle();
    const after = m.host.querySelector(badge)?.textContent ?? null;
    expect({ divider, writes, after, unexpected }).toEqual({
      divider: test.divider,
      writes: expectedWrites(test),
      after: null,
      unexpected: [],
    });
  },
);
