// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it, vi } from 'vitest';
import { DIRECT, GROUP, seventeenRooms } from '../surfaces/team-chat-stand-in.ts';
import { expectReads, followed, open, settle } from './chat-live-fixture.tsx';

it('keeps room 17 on the shared poll during a directory outage and retires a refused draft', async () => {
  const s = seventeenRooms(DIRECT);
  const m = await open(s, { chat: GROUP, team: DIRECT });
  const field = '.tmc__conv .composer input';
  const editor = m.host.querySelector(field);
  await m.type(field, 'Waiting for names');
  const topics = followed(s);
  expect(topics).toHaveLength(16);
  expect(topics).toContain(`conversation:${DIRECT}`);
  expect(topics).toContain(`conversation:${GROUP}`);
  s.reads.length = 0;
  const save = vi.spyOn(s.client, 'setAvailability').mockResolvedValue({ ok: true, value: {} });
  const read = vi.spyOn(s.client, 'read');
  read.mockResolvedValueOnce({ unavailable: true, because: 'Offline' });
  await m.click('.tmc__me .tmc__set');
  await m.type('.tmc__me input[name="reason"]', 'Lunch');
  await m.click('.tmc__me button[type="submit"]');
  expect(save).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledExactlyOnceWith('team.list', {});
  expect(m.host.querySelector(field)).toBe(editor);
  expect(editor).toHaveProperty('placeholder', 'Message Teammate');
  expect(followed(s)).toEqual(topics);
  const message = s.chats[DIRECT]?.messages[0];
  if (!message) throw new Error('Missing direct message');
  message.body = 'Edited while names were unavailable';
  await settle(30_000);
  expectReads(
    s,
    topics.map((topic) => topic.slice('conversation:'.length)),
  );
  expect(m.find('.tmc__conv')?.textContent).toContain(message.body);
  expect(m.host.querySelector(field)).toBe(editor);
  expect(editor).toHaveProperty('value', 'Waiting for names');
  read.mockResolvedValueOnce({ refused: true, code: 'NOT_FOUND', names: [], fixes: [] });
  s.send('invalidate', `conversation:${DIRECT}`);
  await settle();
  expect(m.host.querySelector(field)).toBeNull();
  expect(m.text()).not.toContain(message.body);
  expect(s.sent).toEqual([]);
});
