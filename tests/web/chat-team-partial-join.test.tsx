// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { DIRECT, GROUP, said, server } from '../surfaces/team-chat-stand-in.ts';
import { hostedLive } from '../support/hosted-live.ts';
import { expectReads, open, settle } from './chat-live-fixture.tsx';

const missing = `conversation:${GROUP}`;
let late: (() => void) | undefined;

// A board can be served by a room that did not join. Only its acknowledgement is withheld.
vi.mock('@supabase/realtime-js', () => ({
  RealtimeClient: class {
    setAuth() {
      return Promise.resolve();
    }
    channel(topic: string) {
      return {
        on() {},
        subscribe(report: (value: string) => void) {
          const join = () => report('SUBSCRIBED');
          if (topic.endsWith(missing)) late = join;
          else queueMicrotask(join);
        },
      };
    }
    removeAllChannels() {
      return Promise.resolve([]);
    }
    disconnect() {
      return Promise.resolve();
    }
  },
}));

function isolate() {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Unexpected network request');
    }),
  );
  vi.stubGlobal(
    'WebSocket',
    vi.fn(() => {
      throw new Error('Unexpected socket');
    }),
  );
}

async function partial() {
  isolate();
  const api = server();
  const group = api.chats[GROUP]!;
  group.view['canManage'] = true;
  const hosted = hostedLive({
    businessKey: 'alpha',
    businessId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    personId: 'p-me',
    rest: api.fetch,
  });
  hosted.boardAlso.push(hosted.channel(missing));
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: hosted.fetch,
  });
  const m = await open({ ...api, client }, { chat: GROUP, team: GROUP });
  await settle(11_000);
  expect(hosted.mints.at(-1)).toContain(missing);
  expect(late).toBeTypeOf('function');
  api.reads.length = 0;
  const writes = vi.spyOn(client, 'mutate').mockResolvedValueOnce({
    refused: true,
    code: 'NOT_FOUND',
    names: [],
    fixes: ['Check the group name.'],
  });
  await m.click('.tmc__rename');
  await m.type('form.tmc__renaming input[name="name"]', 'Launch week');
  await m.click('form.tmc__renaming button[type="submit"]');
  expect(m.text()).toContain('Check the group name.');
  expect(m.find('.tmc__glist .cbadge')?.textContent).toBe('1');
  await m.click('.tmc__conv .tmc__scroll');
  await settle();
  await settle();
  expect(m.find('.tmc__glist .cbadge')).toBeNull();
  expect(m.text()).toContain('Check the group name.');
  expectReads(api, [], 1);
  return { api, group, m, writes };
}

it('partial coverage refreshes a shared badge without hiding the rename refusal or repeating a write', async () => {
  const { api, group, m, writes } = await partial();
  api.reads.length = 0;
  await settle(24_000);
  expectReads(api, [DIRECT, GROUP]);
  api.reads.length = 0;
  const post = said('late-post', 'p-bo', '2026-10-02T12:00:00.000Z');
  group.messages.push(post);
  Object.assign(group.view, { lastMessageAt: post.at, unread: 1 });
  await settle(3000);
  expect(api.reads).toEqual([]);
  expect(m.text()).not.toContain(post.body);
  await settle(3000);
  await settle();
  expectReads(api, [GROUP], 1);
  expect(m.find('.chat-page')?.textContent).toContain(post.body);
  expect(m.find('.tmc__conv')?.textContent).toContain(post.body);
  expect(m.find('.tmc__glist .cbadge')?.textContent).toBe('1');
  expect(m.text()).toContain('Check the group name.');

  await settle(4000);
  api.reads.length = 0;
  const join = late;
  if (!join) throw new Error('No pending join');
  await act(join);
  await settle();
  await settle();
  expectReads(api, [GROUP], 1);
  api.reads.length = 0;
  await settle(30_000);
  expectReads(api, [DIRECT, GROUP]);
  expect(m.text()).toContain('Check the group name.');
  expect(writes.mock.calls.map(([name]) => name)).toEqual(['chat.rename_group', 'chat.mark_read']);
});
