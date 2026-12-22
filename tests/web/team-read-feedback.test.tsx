// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { TeamScreen } from '../../apps/web/src/screens/Team.tsx';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { heldServer } from '../surfaces/team-chat-held-stand-in.ts';
import {
  chatPage,
  commands,
  releaseAnswer,
  runner,
  settle,
  start,
  team,
  until,
} from '../surfaces/team-chat-command-fixture.tsx';
import { DIRECT, GROUP } from '../surfaces/team-chat-stand-in.ts';

const refusal = 'Read the group again.';
const lost = 'the answer was lost';
const person = '[data-person="p-bo"]';
const badge = (m: Mounted) => m.find(`${person} .cbadge`);
const notice = (m: Mounted) => m.find('[role="alert"]')?.textContent ?? '';

async function rename() {
  const { api, m } = await team();
  api.settings.holdCommands = true;
  api.settings.reply = 'refuse';
  await m.click('.tmc__rename');
  await m.type('form.tmc__renaming input[name="name"]', 'New crew');
  await m.click('form.tmc__renaming button[type="submit"]');
  await until(() => api.heldCount() === 1);
  expect(commands(api, '/chat/rename_group')[0]?.body).toMatchObject({
    conversationId: GROUP,
    name: 'New crew',
  });

  return { api, m };
}

async function readDirect({ api, m }: Awaited<ReturnType<typeof team>>, reply: 'answer' | 'lose') {
  const pending = api.heldCount();
  api.settings.reply = reply;
  expect(badge(m)?.textContent).toBe('1');
  await m.click(`${person} button.tmc__face`);
  await until(() => api.heldCount() === pending + 1);
  expect(commands(api, '/chat/mark_read')[0]?.body['conversationId']).toBe(DIRECT);
}

it('Team reports a refused rename even after marking a different conversation read', async () => {
  const { api, m } = await rename();
  await readDirect({ api, m }, 'answer');
  await act(() => api.letGo(1));
  await until(() => badge(m) === null);
  await releaseAnswer(api);
  expect(notice(m)).toContain(refusal);
});

it('Team shows the refusal while the receipt waits and after the badge clears', async () => {
  const { api, m } = await rename();
  api.settings.commitReceipt = 'onAnswer';
  await readDirect({ api, m }, 'answer');
  await releaseAnswer(api);
  expect(notice(m)).toContain(refusal);
  expect(badge(m)?.textContent).toBe('1');
  await releaseAnswer(api);
  await until(() => badge(m) === null);
  expect(notice(m)).toContain(refusal);
});

it('starting a later read leaves an existing rename refusal visible', async () => {
  const screen = await rename();
  const { api, m } = screen;
  await releaseAnswer(api);
  expect(notice(m)).toContain(refusal);
  await readDirect(screen, 'answer');
  expect(notice(m)).toContain(refusal);
  await releaseAnswer(api);
  await until(() => badge(m) === null);
  expect(notice(m)).toContain(refusal);
});

it.each(['receipt', 'rename'])('both failures stay visible when %s fails first', async (first) => {
  const { api, m } = await rename();
  api.settings.commitReceipt = 'onAnswer';
  await readDirect({ api, m }, 'lose');
  await act(() => api.letGo(first === 'receipt' ? 1 : 0));
  await until(() => notice(m).includes(first === 'receipt' ? lost : refusal));
  await releaseAnswer(api);
  expect(notice(m)).toContain(refusal);
  expect(notice(m)).toContain(lost);
  expect(badge(m)?.textContent).toBe('1');
});

it('a late rename refusal cannot replace feedback from a newer removal', async () => {
  const { api, m } = await rename();
  api.settings.reply = 'lose';
  await m.click('.tmc__remove');
  await until(() => api.heldCount() === 2);
  expect(commands(api, '/chat/change_members')).toHaveLength(1);
  await act(() => api.letGo(1));
  await until(() => notice(m).includes(lost));
  await releaseAnswer(api);
  expect(notice(m)).toContain(lost);
  expect(notice(m)).not.toContain(refusal);
});

it('retrying a lost receipt clears only its own error and reuses its operation ID', async () => {
  const { api, m } = await rename();
  api.settings.commitReceipt = 'onAnswer';
  await readDirect({ api, m }, 'lose');
  await releaseAnswer(api);
  await releaseAnswer(api);
  expect(notice(m)).toContain(lost);
  expect(notice(m)).toContain(refusal);
  api.settings.reply = 'answer';
  await m.click('.tmc__conv .tmc__scroll');
  await until(() => api.heldCount() === 1);
  const markers = commands(api, '/chat/mark_read');
  expect(markers).toHaveLength(2);
  expect(markers[0]?.body['operationId']).toBeTypeOf('string');
  expect(markers[1]?.body['operationId']).toBe(markers[0]?.body['operationId']);
  expect(notice(m)).not.toContain(lost);
  expect(notice(m)).toContain(refusal);
  await releaseAnswer(api);
  await until(() => badge(m) === null);
  expect(notice(m)).toContain(refusal);
});

it('a refreshed marker prevents a duplicate receipt after the answer is lost', async () => {
  const { api, m } = await rename();
  const reads = vi.spyOn(api.client, 'read');
  await readDirect({ api, m }, 'lose');
  await until(() => badge(m) === null);
  expect(api.heldCount()).toBe(2);
  expect(reads).toHaveBeenCalledWith('chat.messages', { conversationId: DIRECT });
  expect(reads.mock.calls.some(([name]) => name === 'chat.conversations')).toBe(false);
  await releaseAnswer(api);
  await releaseAnswer(api);
  expect(notice(m)).toContain(refusal);
  expect(notice(m)).toContain(lost);
  await m.click('.tmc__conv .tmc__scroll');
  await settle();
  expect(commands(api, '/chat/mark_read')).toHaveLength(1);
  expect(api.heldCount()).toBe(0);
  expect(badge(m)).toBeNull();
});

it.each(['grant', 'client'])(
  'a %s switch retires visible and pending feedback even on return',
  async (change) => {
    const screen = await rename();
    const { api, m } = screen;
    const writes = vi.spyOn(api.client, 'mutate');
    await readDirect(screen, 'lose');
    const receipt = writes.mock.results[0];
    if (receipt?.type !== 'return') throw new Error('Missing receipt promise');
    const marker = commands(api, '/chat/mark_read')[0];
    expect(marker?.body['operationId']).toBeTypeOf('string');
    await releaseAnswer(api);
    expect(notice(m)).toContain(refusal);
    const client = change === 'client' ? heldServer().client : api.client;
    const grantKey = change === 'grant' ? 'alpha:ana:1' : 'alpha:ana:0';
    const face = `${person} button.tmc__face`;
    expect(api.heldCount()).toBe(1);
    await m.render(<TeamScreen client={client} grantKey={grantKey} />);
    expect(notice(m)).toBe('');
    await until(() => m.find('[data-person="p-bo"] button.tmc__face') !== null);
    expect(notice(m)).toBe('');
    expect(api.heldCount()).toBe(1);
    await m.render(<TeamScreen client={api.client} grantKey="alpha:ana:0" />);
    // The server moved the marker before holding the answer, so nothing opens by default.
    await until(() => m.find('[data-person="p-bo"] button.tmc__face') !== null);
    expect(badge(m)).toBeNull();
    await m.click(face);
    await until(() => m.find('.tmc__conv .msg') !== null);
    expect(notice(m)).toBe('');
    expect(api.heldCount()).toBe(1);
    expect(commands(api, '/chat/mark_read')).toEqual([marker]);
    await releaseAnswer(api);
    await expect(receipt.value).resolves.toMatchObject({ unavailable: true, because: lost });
    expect(api.heldCount()).toBe(0);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(notice(m)).toBe('');
  },
);

function unreadGroup(api: ReturnType<typeof heldServer>) {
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
  const group = api.chats[GROUP];
  if (!group) throw new Error('Missing group');
  group.view = { ...group.view, lastRead: null, unread: 1 };
}

it.each(['before', 'after'])(
  'Chat shows a receipt failure %s a successful membership change',
  async (order) => {
    const api = heldServer();
    unreadGroup(api);
    const m = await mount(chatPage(api, GROUP));
    await until(() => m.find('.chat-page .feed') !== null);
    api.settings.holdCommands = true;
    api.settings.reply = 'refuse';
    await m.click('.chat-page .feed');
    await until(() => api.heldCount() === 1);
    expect(commands(api, '/chat/mark_read')[0]?.body['conversationId']).toBe(GROUP);
    if (order === 'before') {
      await releaseAnswer(api);
      expect(notice(m)).toContain(refusal);
    }
    const pending = api.heldCount();
    api.settings.reply = 'answer';
    await m.click('.chead .avs');
    await m.click('dialog .tmc__remove');
    await until(() => api.heldCount() === pending + 1);
    expect(commands(api, '/chat/change_members')).toHaveLength(1);
    if (order === 'before') expect(notice(m)).toContain(refusal);
    await act(() => api.letGo(pending));
    await settle();
    if (order === 'after') await releaseAnswer(api);
    expect(notice(m)).toContain(refusal);
  },
);

it.each([
  ['Team', 'before'],
  ['Team', 'after'],
  ['Chat', 'before'],
  ['Chat', 'after'],
])('%s keeps a direct receipt lost %s a group success', async (screen, order) => {
  const api = heldServer();
  const chat = screen === 'Chat';
  unreadGroup(api);
  const m = chat
    ? await mount(chatPage(api, DIRECT))
    : await mount(<TeamScreen client={api.client} grantKey="alpha:ana:0" />);
  await until(() => m.find(chat ? '.chat-page .feed' : '.tmc__conv .msg') !== null);
  api.settings.holdCommands = true;
  api.settings.reply = 'lose';
  await m.click(chat ? '.chat-page .feed' : `${person} button.tmc__face`);
  await until(() => api.heldCount() === 1);
  if (order === 'before') {
    await releaseAnswer(api);
    expect(notice(m)).toContain(lost);
  }
  const pending = api.heldCount();
  api.settings.reply = 'answer';
  if (chat) await m.render(chatPage(api, GROUP));
  await m.click(chat ? '.chat-page .feed' : `[data-group="${GROUP}"]`);
  await until(() => api.heldCount() === pending + 1);
  const markers = commands(api, '/chat/mark_read');
  expect(markers.map(({ body }) => body['conversationId'])).toEqual([DIRECT, GROUP]);
  expect(markers[0]?.body['operationId']).not.toBe(markers[1]?.body['operationId']);
  const reads = vi.spyOn(api.client, 'read');
  await act(() => api.letGo(pending));
  await until(() => reads.mock.calls.some(([name]) => name === 'chat.conversations'));
  if (!chat) await until(() => m.all('.cbadge').length === 0);
  if (order === 'after') await releaseAnswer(api);
  expect(notice(m)).toContain(lost);
});

it.each(['pending', 'visible'])('a rejoin retires a %s group receipt', async (state) => {
  const api = heldServer();
  const host = await runner(api.client);
  api.settings.holdCommands = true;
  api.settings.reply = 'lose';
  const pending = start(host, 'chat.mark_read', {
    conversationId: GROUP,
    upTo: '2026-10-01T07:00:00.000Z',
  });
  await until(() => api.heldCount() === 1);
  if (state === 'visible') {
    await releaseAnswer(api);
    expect(host.m.text()).toContain(lost);
  }
  const group = api.chats[GROUP];
  if (!group) throw new Error('Missing group');
  const joinedAt = '2026-10-02T07:00:00.000Z';
  group.view = { ...group.view, joinedAt };
  api.signal('resync', 'board');
  await until(() => {
    const list = host.list();
    return (
      Array.isArray(list) && list.some((v) => v.conversationId === GROUP && v.joinedAt === joinedAt)
    );
  });
  if (state === 'pending') await releaseAnswer(api);
  await expect(pending).resolves.toMatchObject({ unavailable: true, because: lost });
  expect(host.m.text()).toBe('');
});
