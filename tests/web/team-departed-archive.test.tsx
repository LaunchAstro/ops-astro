// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { DIRECT, GROUP, server } from '../surfaces/team-chat-stand-in.ts';
import { open, settle } from './chat-live-fixture.tsx';

const left = 'You left this group.';
const retry = '[data-outcome="unavailable"] button';
const oldWords = 'words g1';

function groupServer() {
  const api = server();
  const group = api.chats[GROUP];
  const direct = api.chats[DIRECT];
  if (!group || !direct) throw new Error('Missing conversation fixture');
  direct.view['lastRead'] = direct.view['lastMessageAt'];
  direct.view['unread'] = 0;
  group.view['joinedAt'] = '2026-10-01T06:00:00.000Z';
  const archive = { status: 200 };
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const response = await api.fetch(url, init);
    if (!String(url).endsWith('/chat/messages') || !String(init?.body).includes(GROUP))
      return response;
    if (archive.status === 503) return Response.json({ error: 'Offline' }, { status: 503 });
    if (archive.status === 404)
      return Response.json(
        { refused: true, code: 'NOT_FOUND', names: [], fixes: [] },
        { status: 404 },
      );
    return response;
  };
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  return { ...api, client, group, archive };
}

function watch(host: HTMLElement) {
  const seen: string[] = [];
  const record = (changes: readonly MutationRecord[]) => {
    for (const change of changes) {
      for (const node of [...change.addedNodes, ...change.removedNodes])
        seen.push(node.textContent ?? '');
      if (change.type === 'characterData')
        seen.push(change.oldValue ?? '', change.target.textContent ?? '');
    }
  };
  const observer = new MutationObserver(record);
  observer.observe(host, {
    childList: true,
    subtree: true,
    characterData: true,
    characterDataOldValue: true,
  });
  return () => {
    record(observer.takeRecords());
    observer.disconnect();
    return seen.join('\n');
  };
}

async function secondDeparture() {
  const api = groupServer();
  const page = await open(api, { team: '', standalone: true });
  expect(page.text()).toContain(oldWords);
  await page.type('.tmc__conv .composer input', 'First draft');
  // The next list sees the new join, without seeing the first departure.
  api.archive.status = 503;
  api.group.messages = [];
  Object.assign(api.group.view, {
    joinedAt: '2026-10-02T08:00:00.000Z',
    lastMessageAt: null,
    unread: 0,
  });
  await act(() => api.send('conversation', 'board'));
  await settle();
  expect(page.text()).not.toContain(oldWords);
  expect(page.text()).not.toContain(left);
  expect(page.find('.tmc__conv .composer')).toBeNull();
  expect(page.host.querySelector(retry)).not.toBeNull();

  const commits = watch(page.host);
  Object.assign(api.group.view, { members: [], joinedAt: null, name: null, canManage: false });
  api.reads.length = 0;
  await act(() => api.send('closed', `conversation:${GROUP}`));
  await settle();
  expect(api.reads).toEqual(['conversations', `messages ${GROUP}`]);
  expect(page.find('.tmc__conv')?.textContent).toBe(left);
  expect(page.find('.tmc__conv :is(input, button, select, textarea, [data-message])')).toBeNull();
  expect(page.host.querySelector(retry)?.textContent).toBe('Try again');
  return { api, page, commits };
}

it('Team shows only the departure until retry reads the new archive without a marker', async () => {
  const { page, api, commits } = await secondDeparture();
  api.archive.status = 200;
  await page.click(retry);
  expect(page.find('.tmc__conv')?.textContent).toBe(left);
  await settle();
  expect(page.host.querySelector(retry)).toBeNull();
  expect(page.text()).toContain(left);
  expect(page.find('.tmc__conv .composer')).toBeNull();
  await page.click('.tmc__conv .tmc__scroll');
  await settle();
  expect(api.reads).toEqual(['conversations', `messages ${GROUP}`, `messages ${GROUP}`]);
  expect(api.sent).toEqual([]);
  const seen = commits();
  expect(seen).toContain(left);
  expect(seen).not.toContain(oldWords);
});

it('Team withdraws the departure and retry when the archive read is refused', async () => {
  const { page, api, commits } = await secondDeparture();
  api.archive.status = 404;
  await page.click(retry);
  await settle();
  expect(page.text()).not.toContain(left);
  expect(page.host.querySelector(retry)).toBeNull();
  expect(page.find('.tmc__conv .composer')).toBeNull();
  expect(page.find('.tmc__conv .tmc__scroll')).toBeNull();
  expect(api.sent).toEqual([]);
  expect(commits()).not.toContain(oldWords);
});
