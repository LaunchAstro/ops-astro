// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #4070: a task drawn in a window in front says it was opened, once, and only
// for the person it is assigned to. One behind another window says nothing.

import { afterEach, beforeEach, expect, it } from 'vitest';
import { STAFF_PROFILES } from '../../packages/ui/src/index.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { useTaskOpened } from '../../apps/web/src/screens/task/task-opened.ts';
import { mount, settle } from '../surfaces/mount.tsx';
import { screen } from '../surfaces/seen-fixture.ts';

let on: ReturnType<typeof screen>;
beforeEach(() => {
  on = screen();
});
afterEach(() => {
  on.restore();
});

type Task = Parameters<typeof useTaskOpened>[2];
const held = (personId: string | null): Task => ({
  id: 'task-1',
  assignee: personId === null ? null : { personId },
});

async function page(first?: Task) {
  const sent: unknown[] = [];
  const state = { down: false };
  const fetch: typeof globalThis.fetch = (input, init) => {
    if (!String(input).endsWith('/task/mark_read')) return new Promise<Response>(() => {});
    const { operationId: _, ...body } = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push(body);
    if (state.down) return Promise.reject(new TypeError('no answer'));
    return Promise.resolve(Response.json({ recordId: null, revision: null, detail: {} }));
  };
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  function Opened({ task }: { readonly task: Task }) {
    useTaskOpened(client, 'alpha:ana', task);
    return null;
  }
  const profiles = { you: 'p-me', people: new Map(), refresh: () => {} };
  const drawn = (task: Task) => (
    <STAFF_PROFILES value={profiles}>
      <Opened task={task} />
    </STAFF_PROFILES>
  );
  const view = await mount(drawn(first));
  await settle();
  const show = async (task: Task): Promise<void> => {
    await view.render(drawn(task));
    await settle();
  };
  return { sent, state, show };
}

const SAID = { recordId: 'task-1' };

it('says so once for its assignee, whatever is read again', async () => {
  const { sent, show } = await page();
  expect(sent).toEqual([]);
  await show(held('p-me'));
  await show(held('p-me'));
  await on.bringToFront();
  expect(sent).toEqual([SAID]);
});

it('says nothing for a task that is somebody else’s, or nobody’s', async () => {
  const { sent, show } = await page(held('p-bo'));
  await show(held(null));
  expect(sent).toEqual([]);
});

it('says nothing behind another window until it is brought to the front', async () => {
  on.behind();
  const { sent } = await page(held('p-me'));
  expect(sent).toEqual([]);
  await on.bringToFront();
  expect(sent).toEqual([SAID]);
});

it('says so again once the task has gone and come back, and after a failure', async () => {
  const { sent, state, show } = await page(held('p-me'));
  await show(held('p-bo'));
  state.down = true;
  await show(held('p-me'));
  expect(sent).toHaveLength(2);
  state.down = false;
  await on.bringToFront();
  await settle();
  expect(sent).toEqual([SAID, SAID, SAID]);
});
