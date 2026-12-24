// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { DIRECT, GROUP, server, seventeenRooms } from '../surfaces/team-chat-stand-in.ts';
import { delayedRoom, expectReads, followed, screens, settle } from './chat-live-fixture.tsx';

const retry = '[data-outcome="unavailable"] button';
const topic = `conversation:${GROUP}`;
const groupMessage = '.chat-page [data-message="g1"]';

function failOnce(s = server()) {
  let failed = false;
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const response = await s.fetch(url, init);
    if (!failed && String(url).endsWith('/chat/messages') && String(init?.body).includes(GROUP)) {
      failed = true;
      return new Response(null, { status: 503 });
    }
    return response;
  };
  return delayedRoom({ ...s, fetch });
}

type Scene = ReturnType<typeof delayedRoom>;

function counts(s: Scene) {
  return {
    list: s.reads.filter((item) => item === 'conversations').length,
    direct: s.reads.filter((item) => item === `messages ${DIRECT}`).length,
    group: s.reads.filter((item) => item === `messages ${GROUP}`).length,
    total: s.reads.length,
  };
}

async function firstRead(s: Scene) {
  const m = await mount(screens(s, { chat: GROUP }));
  await settle();
  expectReads(s, Object.keys(s.chats), 1);
  expect(followed(s)).toContain(topic);
  expect(s.sent).toEqual([]);
  return m;
}

async function failedRead(s: Scene) {
  const m = await firstRead(s);
  expect(m.host.querySelector(retry)?.textContent).toBe('Try again');
  expect(m.find('textarea')).toBeNull();
  await m.render(screens(s, { chat: GROUP }));
  await settle();
  expectReads(s, Object.keys(s.chats), 1);
  expect(m.host.querySelector(retry)).not.toBeNull();
  return m;
}

async function startRetry(s: Scene) {
  const m = await failedRead(s);
  s.hold();
  await m.click(retry);
  await settle();
  expect(m.host.querySelector(retry)).toBeNull();
  expect(m.text()).toContain('Loading the conversation');
  expect(m.find('textarea')).toBeNull();
  expectReads(s, [...Object.keys(s.chats), GROUP], 1);
  return m;
}

async function leaveGroup(s: Scene, m: Mounted) {
  const before = counts(s);
  await m.render(screens(s, { chat: GROUP }));
  await settle();
  expect(counts(s)).toEqual(before);
  await m.render(screens(s, { chat: DIRECT }));
  await settle();
  expect(m.find('.chat-page')?.textContent).toContain('words m2');
  expect(m.host.querySelector(groupMessage)).toBeNull();
  expect(counts(s)).toEqual({ ...before, direct: before.direct + 1, total: before.total + 1 });
}

async function reselect(s: Scene, m: Mounted) {
  const away = counts(s);
  await m.render(screens(s, { chat: GROUP }));
  await settle();
  const selected = counts(s);
  const early = m.host.querySelector(groupMessage)?.textContent ?? null;
  const loading = m.text().includes('Loading the conversation');
  await act(s.release);
  await settle();
  expect(m.find('textarea')).not.toBeNull();
  expect(m.text()).not.toContain('words m2');
  expect(s.sent).toEqual([]);
  return {
    away,
    selected,
    early,
    loading,
    final: counts(s),
    message: m.host.querySelector(groupMessage)?.textContent,
  };
}

it('F2 reselecting during an initial read waits for that answer', async ({ task }) => {
  const s = delayedRoom(server());
  s.hold();
  const m = await firstRead(s);
  expect(m.text()).toContain('Loading the conversation');
  await leaveGroup(s, m);
  const result = await reselect(s, m);
  Object.assign(task.meta, result);
  expect(result.message).toContain('words g1');
  expect(result).toMatchObject({
    early: null,
    loading: true,
    selected: result.away,
    final: result.away,
  });
  expectReads(s, [DIRECT, GROUP, DIRECT], 1);
});

it('F2 reselecting during a first-history retry reuses the pending read', async ({ task }) => {
  const s = failOnce();
  const m = await startRetry(s);
  await leaveGroup(s, m);
  expect(followed(s)).toContain(topic);
  expectReads(s, [DIRECT, GROUP, GROUP, DIRECT], 1);
  const result = await reselect(s, m);
  Object.assign(task.meta, result);
  expect(result.message).toContain('words g1');
  expect(result).toMatchObject({
    early: null,
    loading: true,
    selected: result.away,
    final: result.away,
  });
  expectReads(s, [DIRECT, GROUP, GROUP, DIRECT], 1);
});

it('F2 reselecting cached history supersedes a stalled refresh and shows the newer edit', async ({
  task,
}) => {
  const s = delayedRoom(server());
  const m = await firstRead(s);
  expect(m.host.querySelector(groupMessage)?.textContent).toContain('words g1');
  s.hold();
  s.send('invalidate', topic);
  await settle();
  expectReads(s, [DIRECT, GROUP, GROUP], 1);
  await leaveGroup(s, m);
  const message = s.chats[GROUP]?.messages[0];
  if (!message) throw new Error('Missing group message');
  message.body = 'Edit after the stalled read';
  const result = await reselect(s, m);
  Object.assign(task.meta, result);
  expect(result.early).toContain('Edit after the stalled read');
  expect(result.message).toContain('Edit after the stalled read');
  expect(result.loading).toBe(false);
  expect(result.selected).toEqual({ direct: 2, group: 3, list: 1, total: 6 });
  expectReads(s, [DIRECT, GROUP, GROUP, DIRECT, GROUP], 1);
});

it('F2 a board list refresh retries an unavailable history without a retry click', async ({
  task,
}) => {
  const s = failOnce();
  const m = await failedRead(s);
  const before = counts(s);
  s.send('conversation', 'board');
  await settle();
  Object.assign(task.meta, { before, after: counts(s) });
  expect(m.host.querySelector(retry)).toBeNull();
  expect(m.host.querySelector(groupMessage)?.textContent).toContain('words g1');
  expect(m.find('textarea')).not.toBeNull();
  expectReads(s, [DIRECT, GROUP, GROUP], 2);
  expect(s.sent).toEqual([]);
});

it.for(['initial read', 'retry'])(
  'F2 Team opening room 17 during its %s consumes the arriving history once',
  async (phase, { task }) => {
    const initial = phase === 'initial read';
    const s = initial ? delayedRoom(seventeenRooms()) : failOnce(seventeenRooms());
    if (initial) s.hold();
    const m = initial ? await firstRead(s) : await startRetry(s);
    expect(m.text()).toContain('Loading the conversation');
    await leaveGroup(s, m);
    expect(followed(s)).not.toContain(topic);
    const away = counts(s);
    await m.render(screens(s, { chat: DIRECT, team: GROUP }));
    await settle();
    const pending = counts(s);
    expect(m.find('.tmc__conv')).not.toBeNull();
    expect(m.find('.tmc__conv [data-message="g1"]')).toBeNull();
    await act(s.release);
    await settle();
    Object.assign(task.meta, { away, pending, final: counts(s) });
    expect(m.find('.tmc__conv')?.textContent).toContain('words g1');
    expect(m.find('.chat-page')?.textContent).toContain('words m2');
    expect(followed(s)).toHaveLength(16);
    expect(followed(s)).toContain(topic);
    expect(s.sent).toEqual([]);
    expect({ pending, final: counts(s) }).toEqual({ pending: away, final: away });
    const extra = initial ? [DIRECT] : [GROUP, DIRECT];
    expectReads(s, [...Object.keys(s.chats), ...extra], 1);
  },
);

it('F2 normal reselect refreshes a cached room once without a signal', async ({ task }) => {
  const s = delayedRoom(server());
  const m = await firstRead(s);
  expect(m.host.querySelector(groupMessage)?.textContent).toContain('words g1');
  await leaveGroup(s, m);
  const away = counts(s);
  const message = s.chats[GROUP]?.messages[0];
  if (!message) throw new Error('Missing group message');
  message.body = 'Edit while away';
  await m.render(screens(s, { chat: GROUP }));
  await settle();
  Object.assign(task.meta, { away, selected: counts(s) });
  expect(m.host.querySelector(groupMessage)?.textContent).toContain('Edit while away');
  expectReads(s, [DIRECT, GROUP, DIRECT, GROUP], 1);
  expect(s.sent).toEqual([]);
});

it('F2 a signal during a pending retry still fetches the newer edit once', async () => {
  const s = failOnce();
  const m = await startRetry(s);
  await leaveGroup(s, m);
  const message = s.chats[GROUP]?.messages[0];
  if (!message) throw new Error('Missing group message');
  message.body = 'Edit after retry began';
  s.send('invalidate', topic);
  await settle();
  expectReads(s, [DIRECT, GROUP, GROUP, DIRECT], 1);
  const result = await reselect(s, m);
  expect(result.selected).toEqual(result.away);
  expect(result.loading).toBe(true);
  expect(result.message).toContain(message.body);
  expectReads(s, [DIRECT, GROUP, GROUP, DIRECT, GROUP], 1);
});

it('drops a picked reply recipient removed from the room while names are unavailable', async () => {
  const s = server();
  const group = s.chats[GROUP];
  if (!group) throw new Error('Missing group fixture');
  Object.assign(group.view, { lastRead: group.view['lastMessageAt'], unread: 0 });
  const m = await mount(screens(s, { chat: `${GROUP}&thread=g1`, team: DIRECT }));
  await settle();
  const reply = '.chat-thread textarea';
  await m.type(reply, '@Bo');
  await m.click('.chat-thread [role="option"]');
  expect(m.host.querySelector(reply)).toHaveProperty('value', '@Bo Reyes ');
  vi.spyOn(s.client, 'setAvailability').mockResolvedValue({ ok: true, value: {} });
  vi.spyOn(s.client, 'read').mockResolvedValueOnce({ unavailable: true, because: 'Offline' });
  await m.click('.tmc__me .tmc__set');
  await m.type('.tmc__me input[name="reason"]', 'Lunch');
  await m.click('.tmc__me button[type="submit"]');
  expect(m.find('[data-outcome="unavailable"]')).not.toBeNull();
  s.reads.length = 0;
  group.view['members'] = ['p-me', 'p-cy'];
  s.send('conversation', 'board');
  await settle();
  expectReads(s, [], 1);
  expect(m.find('[data-outcome="unavailable"]')).not.toBeNull();
  expect(m.host.querySelector(reply)).toHaveProperty('value', '@Bo Reyes ');
  await m.click('.chat-thread .chat-composer button[type="submit"]');
  await settle();
  expect(s.sent.filter((one) => one.at === '/chat/send_group')).toMatchObject([
    { body: { conversationId: GROUP, parentId: 'g1', body: '@Bo Reyes', mentions: [] } },
  ]);
});
