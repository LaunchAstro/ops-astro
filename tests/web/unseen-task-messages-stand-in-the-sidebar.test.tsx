// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #4058: under Chat, the sidebar lists the tasks where a message waits, marked and
// said as a conversation is. With nothing new there is no group, and a task the
// reader has just seen leaves it in every tab, without a reload.

import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { UnreadTaskView } from '../../packages/core-wire/src/index.ts';
import { taskMarkedRead } from '../../apps/web/src/data/task-unread.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { TaskRail } from '../../apps/web/src/screens/team/task-rail.tsx';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';

const GROUP = '[aria-label="Tasks with new messages"]';
const open: Mounted[] = [];
afterEach(async () => {
  for (const view of open.splice(0)) {
    // oxlint-disable-next-line no-await-in-loop -- one page at a time
    await view.unmount();
  }
});

const waiting = (name: string, unread: number, mentions = 0): UnreadTaskView => ({
  recordId: `r-${name}`,
  key: `T-${name}`,
  title: `Task ${name}`,
  unread,
  mentions,
  firstMessageId: `m-${name}`,
});

async function sidebar(tasks: unknown, here = '/projects', status = 200) {
  const state = { answer: tasks, asked: 0 };
  const fetch: typeof globalThis.fetch = (input) => {
    if (!String(input).endsWith('/task/unread')) return new Promise<Response>(() => {});
    state.asked += 1;
    return Promise.resolve(Response.json(state.answer, { status }));
  };
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  const view = await mount(<TaskRail client={client} grantKey="alpha:ana" here={here} />);
  open.push(view);
  await settle();
  const rows = () =>
    view.all(`${GROUP} a`).map((link) => ({
      said: link.getAttribute('aria-label'),
      number: link.querySelector('.cbadge')?.textContent ?? null,
      dot: link.querySelector('.newdot') !== null,
      href: link.getAttribute('href'),
    }));
  return { client, state, view, rows };
}
const list = (...tasks: readonly UnreadTaskView[]) => ({ ok: true, unreadTasks: tasks });

it('marks a new message with a dot and a mention with its number, each said in words', async () => {
  const { rows, view } = await sidebar(list(waiting('a', 3), waiting('b', 4, 2)));
  expect(rows()).toEqual([
    { said: 'Task a, new messages', number: null, dot: true, href: '/task/T-a#m-a' },
    { said: 'Task b, 2 mentions', number: '2', dot: false, href: '/task/T-b#m-b' },
  ]);
  expect(view.find(`${GROUP} h2`)?.textContent).toBe('Tasks');
});

it('draws no group when nothing waits, nor for a reader who is refused', async () => {
  expect((await sidebar(list())).view.find(GROUP)).toBeNull();
  const refused = { refused: true, code: 'NOT_FOUND', names: [], fixes: [] };
  expect((await sidebar(refused, '/projects', 404)).view.find(GROUP)).toBeNull();
});

it('shows five and leads to the rest in Notifications', async () => {
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const { rows, view } = await sidebar(list(...names.map((name) => waiting(name, 1))));
  expect(rows().map((row) => row.said)).toEqual([
    ...names.slice(0, 5).map((name) => `Task ${name}, new messages`),
    null,
  ]);
  const rest = view.find(`${GROUP} a:last-of-type`);
  expect(rest?.textContent).toBe('2 more');
  expect(rest?.getAttribute('href')).toMatch(/\?show=tasks$/u);
});

it('names a task without a title by its key, and knows the one that is open', async () => {
  const { rows, view } = await sidebar(list({ ...waiting('a', 1), title: null }), '/task/T-a');
  expect(rows()[0]?.said).toBe('T-a, new messages');
  expect(view.find(`${GROUP} [aria-current="page"]`)).not.toBeNull();
});

it('a task seen here leaves the list at once, and the other tabs are told', async () => {
  const { client, state, rows } = await sidebar(list(waiting('a', 1), waiting('b', 1)));
  const told = vi.fn();
  const other = new BroadcastChannel('ops-astro.conversation-read');
  other.addEventListener('message', told);
  state.answer = list(waiting('b', 1));
  await act(async () => {
    taskMarkedRead(client);
    await vi.waitFor(() => {
      expect(told).toHaveBeenCalledOnce();
    });
  });
  await settle();
  expect(rows().map((row) => row.said)).toEqual(['Task b, new messages']);
  // The browser's other tab marks one too.
  state.answer = list();
  await act(async () => {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel takes no origin
    other.postMessage('another tab');
    await vi.waitFor(() => {
      expect(state.asked).toBe(3);
    });
  });
  other.close();
  await settle();
  expect(rows()).toEqual([]);
});
