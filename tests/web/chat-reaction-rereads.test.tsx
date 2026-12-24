// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #3199 review findings 2 and 3: a reaction rereads only its own conversation,
// an unchanged list rereads no conversation, and the 30-second reread of
// followed conversations shows other people's reactions.
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { DIRECT, GROUP, said, server, seventeenRooms } from '../surfaces/team-chat-stand-in.ts';
import { FakeRealtime } from '../support/fake-realtime.ts';
import { hostedLive } from '../support/hosted-live.ts';
import {
  elapse,
  except,
  expectReads,
  followed,
  open,
  screens,
  settle,
} from './chat-live-fixture.tsx';

it('a reaction rereads only its own conversation, and the list refresh after it rereads none', async () => {
  const s = server();
  const m = await open(s, { chat: GROUP });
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
  const s = server();
  const m = await open(s, { chat: GROUP });
  expect(m.find('[aria-label="Rocket: 2"]')).toBeNull();
  const first = s.chats[GROUP]?.messages[0];
  if (first !== undefined) first.reactions = [{ emoji: '🚀', count: 2, mine: false }];
  s.reads.length = 0;
  await settle(30_000);
  expect(s.reads.filter((one) => one.startsWith('messages')).toSorted()).toEqual(
    [`messages ${DIRECT}`, `messages ${GROUP}`].toSorted(),
  );
  expect(m.find('[aria-label="Rocket: 2"]')?.getAttribute('aria-pressed')).toBe('false');
});

const oldestRooms = [
  { kind: 'group', id: GROUP },
  { kind: 'direct', id: DIRECT },
];

it.each(oldestRooms)(
  'Chat shows a missed reaction in the 17th $kind without a new message',
  async ({ id }) => {
    const s = seventeenRooms(id);
    const m = await open(s, { chat: id });
    s.chats[id]!.messages[0]!.reactions = [{ emoji: '🚀', count: 2, mine: false }];
    s.reads.length = 0;
    await settle(30_000);
    expect(m.find('[aria-label="Rocket: 2"]')).not.toBeNull();
    expect(followed(s)).toHaveLength(16);
    expect(followed(s)).toContain(`conversation:${id}`);
    expectReads(s, except(s, id === GROUP ? DIRECT : GROUP));
    s.chats[id]!.messages[0]!.reactions = [];
    await settle(30_000);
    expect(m.find('[aria-label="Rocket: 2"]')).toBeNull();
  },
);

it.each(oldestRooms)(
  'Team follows the 17th $kind and preserves typing on a live edit',
  async ({ id }) => {
    const s = seventeenRooms(id);
    const m = await open(s, { team: id });
    const field = '.tmc__conv .composer input';
    expect(m.host.querySelector(field)).not.toBeNull();
    expect(s.sent).toEqual([]);
    const input = m.host.querySelector<HTMLInputElement>(field);
    input?.focus();
    await m.type(field, 'Draft');
    s.reads.length = 0;
    s.chats[id]!.messages[0]!.body = 'Edited elsewhere';
    s.send('invalidate', `conversation:${id}`);
    await settle();
    expect(m.find('.tmc__conv')?.textContent).toContain('Edited elsewhere');
    expect(m.host.querySelector(field)).toHaveProperty('value', 'Draft');
    expect(document.activeElement).toBe(input);
    expectReads(s, [id]);
    expect(followed(s)).toContain(`conversation:${id}`);
    expect(followed(s)).toHaveLength(16);
  },
);

it('the Team dock and Chat share 16 slots and release them on switch and close', async () => {
  const s = seventeenRooms();
  const m = await open(s, { team: '', chat: GROUP });
  expect(m.find('.tmc__conv [data-message="m2"]')).not.toBeNull();
  expect(m.find('.chat-page [data-message="g1"]')).not.toBeNull();
  expect(s.sent).toEqual([]);
  expect(followed(s)).toHaveLength(16);
  expect(followed(s)).toContain(`conversation:${GROUP}`);
  expect(followed(s)).toContain(`conversation:${DIRECT}`);

  await m.click(`[data-group="${GROUP}"]`);
  await settle();
  expect(followed(s)).not.toContain(`conversation:${DIRECT}`);
  await m.render(screens(s, { team: GROUP, chat: DIRECT }));
  expect(followed(s)).toHaveLength(16);
  expect(followed(s)).toContain(`conversation:${DIRECT}`);
  await m.render(screens(s, { chat: DIRECT }));
  expect(followed(s)).not.toContain(`conversation:${GROUP}`);
});

it('Chat skips hidden polls and refreshes the open thread once on return', async () => {
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const s = seventeenRooms();
  const m = await open(s, { chat: `${GROUP}&thread=g1` });
  const field = '.chat-thread textarea';
  expect(m.host.querySelector(field)).not.toBeNull();
  s.state.refuse = { refused: true, code: 'FIELD_VALUE_INVALID', names: [], fixes: [] };
  await m.type(field, 'Unsent reply');
  await m.click('.chat-thread button[type="submit"]');
  await settle();
  await m.click('.chat-thread [data-unsent-edit]');
  await m.type(field, 'Edited reply');
  const input = m.host.querySelector<HTMLTextAreaElement>(field);
  await act(() => input?.focus());
  await settle();
  visible.mockReturnValue('hidden');
  await act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  s.reads.length = 0;
  s.chats[GROUP]!.messages[0]!.body = 'While hidden';
  await settle(30_000);
  expect(s.reads).toEqual([]);
  visible.mockReturnValue('visible');
  await act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await settle();
  expectReads(s, except(s, DIRECT), 1);
  expect(document.activeElement).toBe(input);
  expect(m.find('.chat-thread')?.textContent).toContain('While hidden');
  expect(m.host.querySelector(field)).toHaveProperty('value', 'Edited reply');
  s.state.refuse = null;
  await m.click('.chat-thread button[type="submit"]');
  await settle();
  expect(
    s.sent.filter((one) => one.at === '/chat/send_group').map((one) => one.body),
  ).toMatchObject([
    { parentId: 'g1', body: 'Unsent reply' },
    { parentId: 'g1', body: 'Edited reply' },
  ]);
  expect([...s.posted.values()]).toEqual(['Edited reply']);
});

it('the first unread direct stays live when a background group gains unread messages', async () => {
  const s = seventeenRooms(DIRECT);
  const m = await open(s, { team: '' });
  expect(m.find('.tmc__conv [data-message="m2"]')).not.toBeNull();
  expect(m.find('[data-person="p-bo"] .cbadge')?.textContent).toBe('1');
  const group = s.chats[GROUP]!;
  const at = '2026-10-03T10:00:00.000Z';
  group.messages.push(said('g2', 'p-bo', at));
  Object.assign(group.view, { lastMessageAt: at, unread: 2 });
  s.send('conversation', 'board');
  await settle();
  expect(m.find(`[data-group="${GROUP}"]`)?.closest('li')?.textContent).toContain('2');
  expect(followed(s)).toContain(`conversation:${DIRECT}`);
  expect(s.sent).toEqual([]);
  await m.click(`[data-group="${GROUP}"]`);
  await settle();
  expect(followed(s)).not.toContain(`conversation:${DIRECT}`);
  await m.click('[data-person="p-bo"] .tmc__face');
  await settle();
  expect(followed(s)).toContain(`conversation:${DIRECT}`);
});

it('a closed group gives its slot back to a current conversation and stays read-only', async () => {
  const s = seventeenRooms();
  const m = await open(s, { team: GROUP });
  expect(m.find('.tmc__conv [data-message="g1"]')).not.toBeNull();
  expect(followed(s)).toContain(`conversation:${GROUP}`);
  Object.assign(s.chats[GROUP]!.view, { members: [], name: null, unread: 0 });
  s.send('closed', `conversation:${GROUP}`);
  await settle();
  expect(m.text()).toContain('You left this group.');
  expect(m.find('.tmc__conv .composer')).toBeNull();
  expect(followed(s)).not.toContain(`conversation:${GROUP}`);
  expect(followed(s)).toContain(`conversation:${DIRECT}`);
});

it('a different reader takes over the refresh without inheriting the previous selection', async () => {
  const first = seventeenRooms();
  const m = await open(first, { team: GROUP });
  expect(m.find('.tmc__conv [data-message="g1"]')).not.toBeNull();
  expect(followed(first)).toContain(`conversation:${GROUP}`);
  const next = seventeenRooms();
  await m.render(screens(next, { team: '', reader: 'beta:other' }));
  await settle();
  expect(m.find('.tmc__conv [data-message="m2"]')).not.toBeNull();
  first.reads.length = 0;
  next.reads.length = 0;
  await settle(30_000);
  expect(first.reads).toEqual([]);
  expect(next.reads).toContain(`messages ${DIRECT}`);
  expect(next.reads).not.toContain(`messages ${GROUP}`);
});

it('Chat recovers a change in room 17 on socket rejoin before the next poll', async () => {
  const socket = new FakeRealtime().install();
  const s = seventeenRooms();
  const hosted = hostedLive({
    businessKey: 'alpha',
    businessId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    personId: 'p-me',
    rest: s.fetch,
  });
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: hosted.fetch,
  });
  const m = await open({ ...s, client }, { chat: GROUP });
  await elapse(5_000);
  expect(m.text()).toContain('words g1');
  s.reads.length = 0;
  socket.drop();
  expect(socket.held()).toEqual([]);
  s.chats[GROUP]!.messages[0]!.body = 'During the interruption';
  await elapse(20_000);
  expect(m.text()).toContain('During the interruption');
  expect(socket.held()).toContain(hosted.channel(`conversation:${GROUP}`));
  expectReads(s, except(s, DIRECT), 1);
  expect(s.sent).toEqual([]);
});
