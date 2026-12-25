// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatScreen } from '../../apps/web/src/screens/Chat.tsx';
import { ChatListProvider, useChatList } from '../../apps/web/src/screens/team/chat-list.tsx';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { GROUP, server } from '../surfaces/team-chat-stand-in.ts';

type Client = ReturnType<typeof server>['client'];
type Answer = Awaited<ReturnType<Client['mutate']>>;
const saved = (revision: number): Answer => ({ ok: true, value: { recordId: GROUP, revision } });
const lost: Answer = { unavailable: true, because: 'Answer lost' };
const refused: Answer = { refused: true, code: 'FIELD_VALUE_INVALID', names: ['about'], fixes: [] };
const field = 'dialog[open] textarea';
const intro = '.intro__about';
const add = '[aria-label="Add reaction"]';
const heart = '[aria-label="Heart: 1"]';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function tick() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(40);
  });
}

function Refresh() {
  const list = useChatList();
  return (
    <button data-refresh onClick={list?.reload}>
      Refresh
    </button>
  );
}

function screen(client: Client) {
  const grantKey = 'alpha:me:0';
  return (
    <ChatListProvider client={client} grantKey={grantKey}>
      <ChatScreen
        client={client}
        grantKey={grantKey}
        storage={null}
        address={`/chat?conversation=${GROUP}`}
        navigate={() => {}}
      />
      <Refresh />
    </ChatListProvider>
  );
}

async function settle(page: Mounted) {
  await tick();
  await tick();
  await tick();
  expect(page.find('[data-message="g1"]')).not.toBeNull();
}

async function open() {
  const first = server();
  for (const { view } of Object.values(first.chats)) {
    view['lastRead'] = view['lastMessageAt'];
    view['unread'] = 0;
  }
  const view = first.chats[GROUP]?.view;
  const message = first.chats[GROUP]?.messages[0];
  if (!view || !message) throw new Error('Missing channel or message');
  Object.assign(view, {
    about: 'Original',
    canManage: true,
    kind: 'channel',
    joinedAt: '2026-09-30T00:00:00.000Z',
  });
  const next = server();
  Object.assign(next.chats, first.chats);
  let reply: ((answer: Answer) => void) | undefined;
  const pending = new Promise<Answer>((resolve) => {
    reply = resolve;
  });
  const writes = vi.spyOn(first.client, 'mutate').mockReturnValueOnce(pending);
  const page = await mount(screen(first.client));
  await settle(page);
  const finish = async (answer: Answer) => {
    await act(async () => {
      if (!reply) throw new Error('Missing reply');
      reply(answer);
      await pending;
    });
    await tick();
  };
  return { first, next, view, message, page, writes, finish };
}

async function save(page: Mounted, words: string) {
  const button = [...page.host.querySelectorAll('button')].find(
    (one) => one.textContent === 'Edit description',
  );
  if (!button || button.disabled) throw new Error('Cannot edit');
  await act(() => {
    button.click();
  });
  expect(page.host.querySelector(field)).toHaveProperty('disabled', false);
  await page.type(field, words);
  await page.click('dialog[open] button[type="submit"]');
}

async function react(page: Mounted) {
  expect(page.host.querySelector(add)).toHaveProperty('disabled', false);
  await page.click(add);
  await page.click('[aria-label="Heart"]');
}

async function cancel(page: Mounted) {
  await page.click('dialog[open] button[type="button"]');
  expect(page.host.querySelector(field)).toBeNull();
}

it.each([true, false])(
  'reads a late first commit after the second save succeeded=%s',
  async (ok) => {
    const { first, view, page, writes, finish } = await open();
    await save(page, 'First');
    await cancel(page);
    writes.mockImplementationOnce(() => {
      if (ok) view['about'] = 'Second';
      return Promise.resolve(ok ? saved(1) : refused);
    });
    await save(page, 'Second');
    await tick();
    expect(page.host.querySelector(intro)?.textContent).toBe(ok ? 'Second' : 'Original');
    expect(writes.mock.calls.map((call) => call[1]['about'])).toEqual(['First', 'Second']);
    const ids = writes.mock.calls.map((call) => call[2]?.operationId);
    expect(ids.every((id) => typeof id === 'string' && id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(2);
    first.reads.length = 0;
    view['about'] = 'First';
    await finish(saved(ok ? 2 : 1));
    if (ok) {
      expect(page.host.querySelector(field)).toBeNull();
      expect(page.find('[role="alert"]')).toBeNull();
    } else {
      expect(page.host.querySelector(field)).toHaveProperty('value', 'Second');
      expect(page.host.querySelector(field)).toHaveProperty('disabled', false);
      expect(page.find('dialog [role="alert"]')?.textContent).toContain('FIELD_VALUE_INVALID');
    }
    expect({
      reads: first.reads,
      visible: page.host.querySelector(intro)?.textContent,
      stored: view['about'],
    }).toEqual({ reads: ['conversations'], visible: 'First', stored: 'First' });
  },
);

async function replace(action: 'description' | 'reaction', answer: Answer) {
  const room = await open();
  const { first, next, page, writes, finish, view, message } = room;
  if (action === 'description') {
    await save(page, 'A');
    await cancel(page);
  } else await react(page);
  expect(writes).toHaveBeenCalledTimes(1);
  const request = writes.mock.calls[0];
  const id = request?.[2]?.operationId;
  if (!request || !id) throw new Error('Missing first request');
  await page.render(screen(next.client));
  await settle(page);
  first.reads.length = 0;
  next.reads.length = 0;
  if (action === 'description') view['about'] = 'A';
  else message.reactions = [{ emoji: '❤️', count: 1, mine: true }];
  await finish(answer);
  expect([first.reads, next.reads]).toEqual([[], []]);
  expect(page.find('[role="alert"]')).toBeNull();
  expect(page.host.querySelector(field)).toBeNull();
  const receipts = new Map([[id, saved(1)]]);
  const again = vi.spyOn(next.client, 'mutate').mockImplementation(async (name, body, options) => {
    await Promise.resolve();
    const key = options?.operationId;
    if (!key) throw new Error('Missing operation ID');
    const replay = receipts.get(key);
    if (replay) return replay;
    if (name === 'chat.rename_group') view['about'] = body['about'];
    if (name === 'chat.react' && body['present'] === true)
      message.reactions = [{ emoji: String(body['emoji']), count: 1, mine: true }];
    receipts.set(key, saved(2));
    return saved(2);
  });
  return { ...room, request, again, receipts };
}

it('uses a fresh description ID after the old client receives success', async () => {
  const { page, view, request, again, receipts, writes } = await replace('description', saved(1));
  view['about'] = 'X';
  await page.click('[data-refresh]');
  await tick();
  expect(page.host.querySelector(intro)?.textContent).toBe('X');
  await save(page, 'A');
  await tick();
  expect(writes).toHaveBeenCalledTimes(1);
  expect(again).toHaveBeenCalledTimes(1);
  expect(request.slice(0, 2)).toEqual(['chat.rename_group', { conversationId: GROUP, about: 'A' }]);
  expect(again.mock.calls[0]?.slice(0, 2)).toEqual(request.slice(0, 2));
  expect(page.host.querySelector(field)).toBeNull();
  expect({
    ids: receipts.size,
    stored: view['about'],
    visible: page.host.querySelector(intro)?.textContent,
  }).toEqual({ ids: 2, stored: 'A', visible: 'A' });
});

it('uses a fresh reaction ID after the old client receives success and the heart is removed', async () => {
  const { page, message, request, again, receipts, writes } = await replace('reaction', saved(1));
  expect(message.reactions?.[0]?.mine).toBe(true);
  message.reactions = [];
  expect(page.host.querySelector(heart)).toBeNull();
  await react(page);
  await tick();
  expect(writes).toHaveBeenCalledTimes(1);
  expect(again).toHaveBeenCalledTimes(1);
  expect(request.slice(0, 2)).toEqual([
    'chat.react',
    { messageId: 'g1', emoji: '❤️', present: true },
  ]);
  expect(again.mock.calls[0]?.slice(0, 2)).toEqual(request.slice(0, 2));
  expect(page.host.querySelector(add)).toHaveProperty('disabled', false);
  expect({
    ids: receipts.size,
    stored: message.reactions.length,
    visible: page.host.querySelector(heart)?.getAttribute('aria-pressed') ?? null,
  }).toEqual({ ids: 2, stored: 1, visible: 'true' });
});

it('replays one description ID when the old client loses its answer', async () => {
  const { page, view, request, again, receipts } = await replace('description', lost);
  expect(page.host.querySelector(intro)?.textContent).toBe('Original');
  await save(page, 'A');
  await tick();
  expect(again.mock.calls).toEqual([request]);
  expect(receipts.size).toBe(1);
  expect(view['about']).toBe('A');
  expect(page.host.querySelector(intro)?.textContent).toBe('A');
  expect(page.host.querySelector(field)).toBeNull();
});

it('keeps a reaction separate from a cancelled description and its retry', async () => {
  const { page, view, writes, finish } = await open();
  await save(page, 'A');
  await cancel(page);
  writes.mockResolvedValueOnce(saved(1));
  await react(page);
  await tick();
  await finish(lost);
  expect(page.find('[role="alert"]')).toBeNull();
  writes.mockResolvedValueOnce(saved(2));
  await save(page, 'A');
  view['about'] = 'A';
  await tick();
  expect(writes.mock.calls.map((call) => call[0])).toEqual([
    'chat.rename_group',
    'chat.react',
    'chat.rename_group',
  ]);
  const ids = writes.mock.calls.map((call) => call[2]?.operationId);
  expect(ids.every((id) => typeof id === 'string' && id.length > 0)).toBe(true);
  expect(ids[0]).toBe(ids[2]);
  expect(ids[0]).not.toBe(ids[1]);
  expect(page.host.querySelector(intro)?.textContent).toBe('A');
  expect(page.host.querySelector(field)).toBeNull();
});
