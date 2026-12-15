// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { TeamScreen } from '../../apps/web/src/screens/Team.tsx';
import { mount, unmountAll } from './perspective-support.tsx';

const ME = 'person-me';
const id = (at: number) => `11111111-1111-4111-8111-${String(at).padStart(12, '0')}`;
const stamp = (at: number) => `2026-10-01T10:00:${String(50 - at).padStart(2, '0')}.000Z`;
async function tick(ms = 1) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const json = (body: unknown): Promise<Response> => Promise.resolve(Response.json(body));
function conversations(kind: 'direct' | 'group') {
  return Array.from({ length: 17 }, (_, at) => ({
    conversationId: id(at),
    kind,
    name: kind === 'group' ? `Group ${String(at)}` : null,
    members: [ME, `person-${String(at)}`],
    canManage: false,
    joinedAt: null,
    lastRead: stamp(at),
    lastMessageAt: stamp(at),
    unread: 0,
  }));
}
function channel(start: (controller: ReadableStreamDefaultController<Uint8Array>) => void) {
  return Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start })));
}
function messages(chat: ReturnType<typeof conversations>[number], body: string) {
  return json({
    ok: true,
    conversationId: chat.conversationId,
    lastRead: chat.lastRead,
    messages: [
      {
        id: `message-${chat.conversationId}`,
        authorId: chat.members[1],
        author: 'Colleague',
        at: chat.lastMessageAt,
        body,
      },
    ],
  });
}

function team(chats: ReturnType<typeof conversations>) {
  return json({
    ok: true,
    you: ME,
    people: [ME, ...chats.map((_, at) => `person-${String(at)}`)].map((personId) => ({
      personId,
      name: personId,
      availability: null,
    })),
  });
}
async function signal(
  stream: ReadableStreamDefaultController<Uint8Array> | undefined,
  topics: readonly string[],
) {
  await act(() => {
    stream?.enqueue(
      new TextEncoder().encode(
        topics.map((topic) => `event: invalidate\ndata: ${topic}\n\n`).join(''),
      ),
    );
  });
  await tick();
}

function world(kind: 'direct' | 'group') {
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const chats = conversations(kind);
  let body = 'Original words';
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const state = { lists: 0, messageReads: [] as string[], joins: [] as string[] };
  const client = new OperationsClient({
    origin: '',
    businessKey: 'synthetic',
    signedIn: true,
    fetch: (input, init) => {
      const path = String(input);
      if (path.includes('/live?')) {
        state.joins.push(path);
        return channel((controller) => {
          stream = controller;
        });
      }
      if (path.endsWith('/team/list')) return team(chats);
      if (path.endsWith('/chat/conversations')) {
        state.lists += 1;
        return json({ ok: true, conversations: chats });
      }
      const sent = JSON.parse(String(init?.body)) as { conversationId: string };
      if (path.endsWith('/chat/messages')) {
        state.messageReads.push(sent.conversationId);
        return messages(
          chats.find((one) => one.conversationId === sent.conversationId)!,
          body,
        );
      }
      return json({ recordId: null, revision: null, detail: {} });
    },
  });
  return {
    client,
    chats,
    state,
    edit: () => {
      body = 'Edited elsewhere';
    },
    signal: (...topics: string[]) => signal(stream, topics),
  };
}

it.each(['group', 'direct'] as const)(
  'the active %s beyond16 recent conversations receives edits while its composer stays mounted',
  async (kind) => {
    const w = world(kind);
    const view = await mount(<TeamScreen client={w.client} grantKey="reader" />);
    await tick();
    await view.click(
      kind === 'group' ? `[data-group="${id(16)}"]` : '[data-person="person-16"] button',
    );
    await tick();
    expect(w.state.joins.at(-1)).toContain(encodeURIComponent(`conversation:${id(16)}`));
    expect(
      new URL(w.state.joins.at(-1)!, 'http://synthetic.test').searchParams
        .getAll('topic')
        .filter((topic) => topic.startsWith('conversation:')),
    ).toHaveLength(16);
    await view.type('.tmc__conv .composer input', 'Unsent words');
    w.edit();
    await w.signal(`conversation:${id(16)}`);
    expect(view.find('.tmc__conv')?.textContent).toContain('Edited elsewhere');
    expect((view.find('.tmc__conv .composer input') as HTMLInputElement).value).toBe(
      'Unsent words',
    );
  },
);

it('an own account marker change refreshes exactly one list and one changed conversation', async () => {
  const w = world('group');
  const view = await mount(<TeamScreen client={w.client} grantKey="reader" />);
  await tick();
  const lists = w.state.lists;
  const reads = w.state.messageReads.length;
  w.chats[16]!.lastRead = '2026-10-01T09:00:00.000Z';
  await w.signal('account');
  expect(w.state.lists).toBe(lists + 1);
  expect(w.state.messageReads.length).toBe(reads + 1);
  expect(view.find(`[data-group="${id(16)}"]`)?.closest('li')?.textContent).toContain('1');
  w.chats[16]!.lastRead = stamp(16);
  await w.signal('account', 'board');
  expect(w.state.lists).toBe(lists + 2);
  expect(w.state.messageReads.length).toBe(reads + 2);
});
