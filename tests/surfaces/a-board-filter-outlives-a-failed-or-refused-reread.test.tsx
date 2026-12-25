// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #1113: the board is read again and the read fails, or is refused. Neither
// draws a row or a name meanwhile. When the board answers again, with nobody's
// task but Ana's, Ben's filter is still on and can be taken off, and Ana's task
// waits for that.

import { act } from 'react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { BoardPanelHost } from '../../apps/web/src/screens/projects-row.ts';
import { Projects } from '../../apps/web/src/screens/Projects.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { json } from './json-response.ts';
import { mount, settle } from './mount.tsx';

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1480 });
});
afterEach(() => {
  window.history.replaceState(null, '', '/');
});

const BEN = { personId: 'p-ben', name: 'Ben Quill' };
const ANA = { personId: 'p-ana', name: 'Ana Reyes' };
const AT_BEN = '/projects/?f=assignee%3Ap-ben';
const SOMEONE = 'Someone not listed';

const task = (id: string, assignee: typeof BEN) => ({
  id,
  key: id,
  title: `Task ${id}`,
  state: { id: 's-1', key: 'active', label: 'Active', machineCategory: 'started' },
  assignee,
  due: null,
  priority: null,
  completedAt: null,
  revision: 1,
  rank: { number: null, score: null, calc: 'not ranked: missing ease' },
  stage: null,
  clientSet: false,
  statePosition: 1000,
  awaitingDecision: false,
  estimateMinutes: null,
  actualMinutes: 0,
  pageLink: null,
});

const tasks =
  (...rows: readonly ReturnType<typeof task>[]) =>
  () =>
    json({ ok: true, tasks: rows, changedAt: null, viewer: null, withheld: 0 });
const persons =
  (...list: readonly (typeof BEN)[]) =>
  () =>
    json({ ok: true, persons: list });
const failed = () => new Response(null, { status: 503 });
const REFUSAL = { refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] };
const refused = () => new Response(JSON.stringify(REFUSAL), { status: 403 });

const settleAll = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) {
    // eslint-disable-next-line no-await-in-loop -- each pass flushes the next hop
    await settle();
  }
};

/** The board at `address`, first with Ben's and Ana's tasks; `reread` answers it anew. */
async function opened(address: string) {
  window.history.replaceState(null, '', address);
  const say = { board: tasks(task('ben-1', BEN), task('ana-1', ANA)), people: persons(BEN, ANA) };
  const respond = (at: string): Response => {
    if (at.includes('/live')) return new Response(null, { status: 404 });
    if (at.endsWith('/inbox/read')) return json({ ok: true, inbox: [] });
    if (at.endsWith('/inbox/count')) return json({ ok: true, owed: 0 });
    if (at.endsWith('/task/board')) return say.board();
    if (at.endsWith('/person/list')) return say.people();
    return json({ ok: true, clients: [], preferences: {} });
  };
  const fetch: typeof globalThis.fetch = (url) => Promise.resolve(respond(String(url)));
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  let changes = 0;
  // Only the count of changes is asked here: a new one is the board's next read.
  const screen = () => (
    <Projects
      client={client}
      grantKey="alpha:mia"
      navigate={() => {}}
      taskPanel={{ changes } as unknown as BoardPanelHost}
    />
  );
  const view = await mount(screen());
  await settleAll();
  const reread = async (board: () => Response, people = say.people): Promise<void> => {
    Object.assign(say, { board, people });
    changes += 1;
    await view.render(screen());
    await settleAll();
  };
  const rows = () => view.all('tr[data-row]').map((one) => (one as HTMLElement).dataset['row']);
  const tag = (name: string) =>
    view.all('.cbd__tag').find((one) => (one.textContent ?? '').includes(name)) ?? null;
  const drop = async (name: string): Promise<void> => {
    // eslint-disable-next-line require-await -- act's async form flushes the event's effects
    await act(async () => {
      (tag(name)?.querySelector('.cbd__tagx') as HTMLElement | null)?.click();
    });
    await settleAll();
  };
  return { view, reread, rows, tag, drop };
}

it.each([
  ['fails', failed],
  ['is refused', refused],
] as const)(
  'a reread that %s draws no row or name, and Ben’s filter is on when Ana’s task comes back',
  async (_how, broken) => {
    const page = await opened(AT_BEN);
    expect(page.rows()).toEqual(['ben-1']);
    await page.reread(broken);
    expect(page.rows()).toEqual([]);
    expect(page.view.text()).not.toMatch(/Ben Quill|Ana Reyes|Task /u);
    await page.reread(tasks(task('ana-1', ANA)));
    expect(page.rows(), 'Ana’s task shows while Ben’s filter is on').toEqual([]);
    expect(page.tag('Ben Quill'), 'Ben’s filter is drawn').not.toBeNull();
    await page.drop('Ben Quill');
    expect(page.rows()).toEqual(['ana-1']);
  },
);

it('a filter already taken off stays off after a refused reread', async () => {
  const page = await opened(AT_BEN);
  await page.drop('Ben Quill');
  expect(page.rows()).toHaveLength(2);
  await page.reread(refused);
  await page.reread(tasks(task('ana-1', ANA)));
  expect(page.rows()).toEqual(['ana-1']);
  expect(page.tag('Ben Quill')).toBeNull();
});

it('with the people list refused too, the filter holds without the name the reader may not see', async () => {
  const page = await opened(AT_BEN);
  await page.reread(refused, refused);
  await page.reread(tasks(task('ana-1', ANA)), refused);
  expect(page.rows()).toEqual([]);
  expect(page.view.text()).not.toContain('Ben Quill');
  expect(page.tag(SOMEONE)).not.toBeNull();
  await page.drop(SOMEONE);
  expect(page.rows()).toEqual(['ana-1']);
});

it('a person the list does not hold is no filter, as any unknown in an address', async () => {
  const page = await opened('/projects/?f=assignee%3Ap-nobody');
  expect(page.rows()).toHaveLength(2);
  expect(page.view.all('.cbd__tag')).toEqual([]);
});
