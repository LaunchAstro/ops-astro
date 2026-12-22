// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { DIRECT, GROUP, server, seventeenRooms } from '../surfaces/team-chat-stand-in.ts';
import { delayedRoom, expectReads, open, screens, settle } from './chat-live-fixture.tsx';

function fallback() {
  const s = seventeenRooms();
  let latest: string[] = [];
  const fetch: typeof globalThis.fetch = (url, init) => {
    const path = String(url);
    if (!path.includes('/live')) return s.fetch(url, init);
    if (path.endsWith('/live/realtime')) {
      const { topics } = JSON.parse(String(init?.body)) as { topics: string[] };
      latest = topics.filter((topic) => topic.startsWith('conversation:'));
    }
    return Promise.resolve(new Response(null, { status: 404 }));
  };
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  return { ...s, client, rooms: () => latest };
}

it('Team first opens room 17 beside Chat during fallback before the next poll', async () => {
  const s = fallback();
  const m = await open(s, { chat: DIRECT });
  expectReads(s, Object.keys(s.chats), 1);
  expect(s.rooms()).toHaveLength(16);
  expect(s.rooms()).not.toContain(`conversation:${GROUP}`);
  const first = s.chats[GROUP]?.messages[0];
  if (!first) throw new Error('Missing group message');
  first.body = 'Edited during fallback';
  s.reads.length = 0;
  await m.render(screens(s, { chat: DIRECT, team: GROUP }));
  await settle();
  expect(s.rooms()).toHaveLength(16);
  expect(s.rooms()).toContain(`conversation:${GROUP}`);
  expect(s.rooms()).toContain(`conversation:${DIRECT}`);
  expectReads(s, [GROUP]);
  expect(m.find('.tmc__conv')?.textContent).toContain(first.body);
  expect(s.sent).toEqual([]);
  s.reads.length = 0;
  await settle(30_000);
  expectReads(
    s,
    s.rooms().map((topic) => topic.slice('conversation:'.length)),
    1,
  );
});

it('Team and Chat opening together load each history once even with different selections', async () => {
  const s = fallback();
  const m = await open(s, { chat: DIRECT, team: GROUP });
  expect(m.find('.tmc__conv [data-message="g1"]')).not.toBeNull();
  expect(s.rooms()).toHaveLength(16);
  expect(s.rooms()).toContain(`conversation:${GROUP}`);
  expect(s.rooms()).toContain(`conversation:${DIRECT}`);
  expectReads(s, Object.keys(s.chats), 1);
  expect(s.sent).toEqual([]);
});

async function startReaction() {
  const s = delayedRoom(server());
  const group = s.chats[GROUP];
  const first = group?.messages[0];
  if (!group || !first) throw new Error('Missing group message');
  Object.assign(group.view, { lastRead: first.at, unread: 0 });
  const m = await open(s, { chat: GROUP });
  s.reads.length = 0;
  s.hold();
  await m.click('[aria-label="Add reaction"]');
  await m.click('[aria-label="Heart"]');
  return { s, m, first };
}

it('an in-flight signal read showing my reaction covers the command answer', async () => {
  const { s, m, first } = await startReaction();
  first.reactions = [{ emoji: '❤️', count: 1, mine: true }];
  s.send('invalidate', `conversation:${GROUP}`);
  await settle();
  expectReads(s, [GROUP], 1);
  expect(m.find('[aria-label="Heart: 1"]')).toBeNull();
  await act(s.release);
  await settle();
  expectReads(s, [GROUP], 1);
  expect(m.find('[aria-label="Heart: 1"]')?.getAttribute('aria-pressed')).toBe('true');
  expect(s.sent).toHaveLength(1);
});

it('a signal read that missed my reaction owes one more history after the answer', async () => {
  const { s, m, first } = await startReaction();
  s.send('invalidate', `conversation:${GROUP}`);
  await settle();
  expectReads(s, [GROUP], 1);
  first.reactions = [{ emoji: '❤️', count: 1, mine: true }];
  await act(s.release);
  await settle();
  expectReads(s, [GROUP, GROUP], 1);
  expect(m.find('[aria-label="Heart: 1"]')?.getAttribute('aria-pressed')).toBe('true');
  expect(s.sent).toHaveLength(1);
});

it('a burst after the reaction answer waits for the old history and reads the latest edit once', async () => {
  const { s, m, first } = await startReaction();
  first.reactions = [{ emoji: '❤️', count: 1, mine: true }];
  await settle();
  expectReads(s, [GROUP], 1);
  s.send('invalidate', `conversation:${GROUP}`);
  await settle();
  first.body = 'Newer edit';
  first.reactions = [{ emoji: '❤️', count: 2, mine: true }];
  s.send('invalidate', `conversation:${GROUP}`);
  await settle();
  expectReads(s, [GROUP], 1);
  await act(s.release);
  await settle();
  expectReads(s, [GROUP, GROUP], 1);
  expect(m.text()).toContain(first.body);
  expect(m.find('[aria-label="Heart: 2"]')?.getAttribute('aria-pressed')).toBe('true');
  expect(s.sent).toHaveLength(1);
});

it('the visible poll supersedes a stalled reaction read and ignores its eventual answer', async () => {
  const { s, m, first } = await startReaction();
  first.reactions = [{ emoji: '❤️', count: 1, mine: true }];
  await settle();
  expectReads(s, [GROUP], 1);
  first.body = 'Changed during the stall';
  s.send('invalidate', `conversation:${GROUP}`);
  await settle();
  expectReads(s, [GROUP], 1);
  s.reads.length = 0;
  await settle(30_000);
  expectReads(s, [DIRECT, GROUP]);
  expect(m.text()).toContain(first.body);
  await act(s.release);
  await settle();
  expectReads(s, [DIRECT, GROUP]);
  expect(m.text()).toContain(first.body);
  expect(s.sent).toHaveLength(1);
});
