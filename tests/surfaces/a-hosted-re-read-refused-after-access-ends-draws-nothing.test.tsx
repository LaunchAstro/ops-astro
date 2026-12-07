// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #1277 PR 3, the director's D5 condition. Realtime keeps a join until its
// token changes or expires (at most 300 s), so a tab whose access ended can
// still hear a signal on a topic it joined before. A signal carries nothing
// but `{ r }`; the page re-reads through the API, which refuses it, and the
// page then shows nothing it read earlier. A tab of another business,
// following a page of the same id, is told nothing.
//
// Feature red: on main the hosted page answers `no-channel`, hears no signal
// and keeps the task it read until the 30-second floor.

import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { TaskDetailScreen } from '../../apps/web/src/screens/TaskDetail.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { FakeRealtime } from '../support/fake-realtime.ts';
import { follower, hostedLive, tabOf } from '../support/hosted-live.ts';
import { mount } from './mount.tsx';

const ALPHA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BETA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MIA = '11111111-1111-4111-8111-111111111111';
const TASK = {
  id: '22222222-2222-4222-8222-222222222222',
  key: 'TSK-2',
  title: 'Quarterly figures for the client',
  description: null,
  state: { id: 's1', key: 'active', label: 'Active', machineCategory: 'started' },
  assignee: null,
  due: null,
  priority: null,
  completedAt: null,
  revision: 1,
  history: [],
  comments: [],
};

const pause = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 5);
  });

async function until(say: string, check: () => boolean, deadline: number): Promise<void> {
  if (check()) return;
  if (Date.now() > deadline) throw new Error(`never happened: ${say}`);
  await act(async () => {
    await pause();
  });
  return until(say, check, deadline);
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  vi.unstubAllGlobals();
});

it(
  'a signal heard after access ended re-reads into the refusal, and the page shows nothing it read',
  { timeout: 20_000 },
  // eslint-disable-next-line max-lines-per-function -- one page, one access ending
  async () => {
    const fake = new FakeRealtime().install();
    let denied = false;
    const reads: number[] = [];
    const alpha = hostedLive({
      businessKey: 'alpha',
      businessId: ALPHA,
      personId: MIA,
      rest: async (url) => {
        if (/\/(person\/list|task\/mentionable)$/u.test(url))
          return json({ ok: true, persons: [] });
        if (!url.endsWith('/task/read')) return;
        reads.push(Date.now());
        await pause();
        return denied
          ? json({ refused: true, code: 'NOT_FOUND', names: [], fixes: ['Check the task.'] }, 404)
          : json({ ok: true, task: { ...TASK } });
      },
    });
    const beta = hostedLive({ businessKey: 'beta', businessId: BETA, personId: MIA });
    const other = follower(tabOf(beta, 'beta'), `task:${TASK.id}`);
    const client = new OperationsClient({
      origin: '',
      businessKey: 'alpha',
      signedIn: true,
      fetch: alpha.fetch,
    });
    const view = await mount(
      <TaskDetailScreen client={client} grantKey="alpha:mia" taskKey={TASK.id} />,
    );
    await until(
      'the task, and its topic joined',
      () =>
        view.find('#task-title') !== null && fake.held().includes(alpha.channel(`task:${TASK.id}`)),
      Date.now() + 5_000,
    );
    expect(view.text()).toContain(TASK.title);
    // The join's own re-read and its pace have passed.
    await act(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 3_200);
      });
    });

    // Access ends. The API refuses the read and any mint; Realtime still holds the join.
    denied = true;
    alpha.ended = true;
    const beside = other.heard.length;
    const before = reads.length;
    fake.broadcast(alpha.channel(`task:${TASK.id}`), 'changed');
    await until('the refused re-read', () => reads.length > before, Date.now() + 4_000);
    await until(
      'the page empty of the task',
      () => view.find('#task-title') === null,
      Date.now() + 4_000,
    );
    expect(view.text()).not.toContain(TASK.title);
    expect(other.heard).toHaveLength(beside);
    other.stop();
    await view.unmount();
  },
);
