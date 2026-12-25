// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatScreen } from '../../apps/web/src/screens/Chat.tsx';
import { ChatListProvider, useChatList } from '../../apps/web/src/screens/team/chat-list.tsx';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { DIRECT, GROUP, server } from '../surfaces/team-chat-stand-in.ts';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
async function tick() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(40);
  });
}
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

const field = 'dialog[open] textarea';
const intro = '.intro__about';
async function edit(page: Mounted, current: string) {
  const button = [...page.host.querySelectorAll('button')].find(
    (b) => b.textContent === 'Edit description',
  );
  if (!button) throw new Error('No description editor');
  await act(() => {
    button.click();
  });
  expect(page.host.querySelector(field)).toHaveProperty('value', current);
}
async function save(page: Mounted, value: string) {
  expect(page.host.querySelector(field)).toHaveProperty('disabled', false);
  await page.type(field, value);
  await page.click('dialog[open] button[type="submit"]');
  await tick();
}

function receiptsForRoom() {
  const api = server();
  for (const { view } of Object.values(api.chats)) {
    view['lastRead'] = view['lastMessageAt'];
    view['unread'] = 0;
  }
  const room = api.chats[GROUP]?.view;
  if (!room) throw new Error('Missing group');
  Object.assign(room, {
    kind: 'channel',
    canManage: true,
    about: 'Original',
    joinedAt: '2026-09-30T00:00:00.000Z',
  });
  // A replay returns the first receipt without applying the command again.
  const receipts = new Map<string, number>();
  const requests: string[] = [];
  const writes = vi.spyOn(api.client, 'mutate').mockImplementation(async (name, body, options) => {
    await Promise.resolve();
    const id = options?.operationId;
    if (name !== 'chat.rename_group' || body['conversationId'] !== GROUP || !id)
      throw new Error('Expected a description save with an operation ID');
    requests.push(String(body['about']));
    const revision = receipts.get(id) ?? receipts.size + 1;
    if (!receipts.has(id)) {
      room['about'] = body['about'];
      receipts.set(id, revision);
    }
    if (requests.length === 1) return { unavailable: true, because: 'Answer lost' };
    return { ok: true, value: { recordId: GROUP, revision } };
  });
  return { api, room, requests, writes, receipts };
}

function Refresh() {
  const list = useChatList();
  return (
    <button data-refresh onClick={list?.reload}>
      Refresh
    </button>
  );
}
function screen(client: ReturnType<typeof server>['client'], grantKey = 'alpha:me', id = GROUP) {
  return (
    <ChatListProvider client={client} grantKey={grantKey}>
      <ChatScreen
        client={client}
        grantKey={grantKey}
        address={`/chat?conversation=${id}`}
        storage={null}
        navigate={() => {}}
      />
      <Refresh />
    </ChatListProvider>
  );
}

async function channel() {
  const { api, room, requests, writes, receipts } = receiptsForRoom();
  const page = await mount(screen(api.client));
  await tick();
  await tick();
  await tick();
  await edit(page, 'Original');
  await save(page, 'A');
  expect(page.find('dialog [role="alert"]')?.textContent).toContain('Answer lost');
  expect(room['about']).toBe('A');
  expect(page.host.querySelector(field)).toHaveProperty('value', 'A');
  const result = () => ({
    calls: writes.mock.calls.length,
    operations: receipts.size,
    stored: room['about'],
    visible: page.host.querySelector(intro)?.textContent,
  });
  return { page, requests, result, api, room, writes };
}

it('reuses one operation for an immediate description retry after a lost answer', async () => {
  const { page, requests, result } = await channel();
  await save(page, 'A');
  expect(page.host.querySelector(field)).toBeNull();
  expect(requests).toEqual(['A', 'A']);
  expect(result()).toEqual({ calls: 2, operations: 1, stored: 'A', visible: 'A' });
});

it('saves A again after B succeeds even when the first A answer was lost', async () => {
  const { page, requests, result } = await channel();
  await save(page, 'B');
  expect(page.host.querySelector(field)).toBeNull();
  expect(result()).toEqual({ calls: 2, operations: 2, stored: 'B', visible: 'B' });
  await edit(page, 'B');
  await save(page, 'A');
  expect(page.host.querySelector(field)).toBeNull();
  expect(requests).toEqual(['A', 'B', 'A']);
  expect(result()).toEqual({ calls: 3, operations: 3, stored: 'A', visible: 'A' });
});

it('keeps an unanswered operation through Cancel and an unchanged retry', async () => {
  const { page, requests, result } = await channel();
  await page.click('dialog[open] button[type="button"]');
  expect(page.host.querySelector(field)).toBeNull();
  await edit(page, 'Original');
  expect(page.find('dialog [role="alert"]')).toBeNull();
  await save(page, 'A');
  expect(requests).toEqual(['A', 'A']);
  expect(result()).toEqual({ calls: 2, operations: 1, stored: 'A', visible: 'A' });
});

it('retires the old edit and its ID on a new membership', async () => {
  const { page, api, room, result } = await channel();
  room['joinedAt'] = '2026-10-02T13:00:00.000Z';
  room['about'] = 'Rejoined';
  const before = api.reads.length;
  await page.click('[data-refresh]');
  await tick();
  expect(page.host.querySelector(field)).toBeNull();
  expect(api.reads.slice(before)).toEqual(['conversations', `messages ${GROUP}`]);
  await act(() => vi.advanceTimersToNextTimerAsync());
  expect(page.host.querySelector(field)).toBeNull();
  expect(api.reads).toHaveLength(before + 2);
  await edit(page, 'Rejoined');
  await save(page, 'A');
  expect(result()).toEqual({ calls: 2, operations: 2, stored: 'A', visible: 'A' });
});

it('keeps the unanswered ID on a room round trip without reopening the form', async () => {
  const { page, api, result } = await channel();
  await page.render(screen(api.client, 'alpha:me', DIRECT));
  expect(page.host.querySelector(field)).toBeNull();
  expect(page.find('[data-message="m2"]')).not.toBeNull();
  await page.render(screen(api.client));
  expect(page.host.querySelector(field)).toBeNull();
  await edit(page, 'Original');
  await save(page, 'A');
  expect(result()).toEqual({ calls: 2, operations: 1, stored: 'A', visible: 'A' });
});

it('retires unanswered IDs on a reader switch', async () => {
  const { page, room, api, result } = await channel();
  room['about'] = 'Other';
  await page.render(screen(api.client, 'alpha:other'));
  await tick();
  await tick();
  await tick();
  expect(page.host.querySelector(field)).toBeNull();
  await edit(page, 'Other');
  await save(page, 'A');
  expect(result()).toEqual({ calls: 2, operations: 2, stored: 'A', visible: 'A' });
});

it('restores the editable draft and retry ID once the same reader and membership return', async () => {
  const { page, writes, api, requests, result } = await channel();
  const next = server();
  Object.assign(next.chats, api.chats);
  const accept = writes.getMockImplementation();
  if (!accept) throw new Error('Missing receipt handler');
  const retries = vi.spyOn(next.client, 'mutate').mockImplementation(accept);
  await page.render(screen(next.client));
  expect(page.host.querySelector(field)).toBeNull();
  await tick();
  await tick();
  await tick();
  expect(page.host.querySelector(intro)?.textContent).toBe('A');
  const restored = page.host.querySelector<HTMLTextAreaElement>(field);
  const draft = { value: restored?.value ?? null, disabled: restored?.disabled ?? null };
  // Keep testing the retry even when the reader has to reopen the editor.
  if (!restored) await edit(page, 'A');
  await save(page, 'A');
  expect(writes).toHaveBeenCalledTimes(1);
  expect(retries).toHaveBeenCalledTimes(1);
  expect(retries.mock.calls[0]?.[2]?.operationId).toBe(writes.mock.calls[0]?.[2]?.operationId);
  expect(requests).toEqual(['A', 'A']);
  expect(result()).toMatchObject({ operations: 1, stored: 'A', visible: 'A' });
  expect(page.host.querySelector(field)).toBeNull();
  expect(draft).toEqual({ value: 'A', disabled: false });
});

async function replaceWhileTyping(change: string) {
  const { api, writes } = receiptsForRoom();
  const page = await mount(screen(api.client));
  await tick();
  await tick();
  await tick();
  await edit(page, 'Original');
  await page.type(field, 'Unsent words');
  const next = receiptsForRoom();
  next.room['about'] = 'Current';
  if (change === 'rejoined') next.room['joinedAt'] = '2026-10-01T00:00:00.000Z';
  if (change === 'withdrawn') next.room['canManage'] = false;
  const reader = change === 'reader' ? 'alpha:other' : 'alpha:me';
  await page.render(screen(next.api.client, reader));
  expect(page.host.querySelector(field)).toBeNull();
  expect(page.text()).not.toContain('Unsent words');
  await tick();
  await tick();
  await tick();
  expect(page.host.querySelector(intro)?.textContent).toBe('Current');
  expect(writes).not.toHaveBeenCalled();
  expect(next.writes).not.toHaveBeenCalled();
  return { page, next };
}

it('restores unsent words only after the same reader can manage the same membership', async () => {
  const { page } = await replaceWhileTyping('same');
  const editor = page.host.querySelector<HTMLTextAreaElement>(field);
  expect({ draft: editor?.value ?? null, enabled: editor?.disabled === false }).toEqual({
    draft: 'Unsent words',
    enabled: true,
  });
});

it.each(['reader', 'rejoined', 'withdrawn'])(
  'does not transfer unsent words when ownership changes on replacement (%s)',
  async (change) => {
    const { page, next } = await replaceWhileTyping(change);
    expect(page.host.querySelector(field)).toBeNull();
    if (change === 'withdrawn') {
      next.room['canManage'] = true;
      await page.click('[data-refresh]');
      await tick();
      expect(page.host.querySelector(field)).toBeNull();
    }
    await edit(page, 'Current');
    expect(page.find('dialog [role="alert"]')).toBeNull();
  },
);

it('keeps the draft hidden when the replacement has no roster', async () => {
  const { page } = await channel();
  const next = receiptsForRoom();
  vi.spyOn(next.api.client, 'read').mockResolvedValue({ unavailable: true, because: 'Offline' });
  await page.render(screen(next.api.client));
  await tick();
  expect(page.find('[data-outcome="unavailable"]')).not.toBeNull();
  expect(page.host.querySelector(field)).toBeNull();
  expect(next.writes).not.toHaveBeenCalled();
});
