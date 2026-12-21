// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// MP-5-12: the Projects board's viewer preset and Review mode drawn, on
// synthetic rows. Every board opens on All tasks (#2347): the viewer's chip is
// off at load, and a plain click narrows to their own. The category chips are
// gone: tags group the work now. The Review chip carries the
// live count of tasks waiting on the viewer's decision; pressing it narrows
// the table to them and drops every assignee filter. The last suite draws it
// from `task.board` through the Projects screen.

import { afterEach, describe, expect, it } from 'vitest';
import { ProjectsBoard } from '../../packages/ui/src/surfaces/ProjectsBoard.tsx';
import type { ProjectRow } from '../../packages/ui/src/board/projects.ts';
import { Projects } from '../../apps/web/src/screens/Projects.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { json } from './json-response.ts';
import { mount, settle, type Mounted } from './mount.tsx';
import { row } from './project-row-fixture.ts';

const NOW = new Date(2026, 8, 30, 10, 0);
const ME = '11111111-1111-4111-8111-111111111111';
const ADA = '22222222-2222-4222-8222-222222222222';

const mine = { id: ME, name: 'Sam Reed', agent: false };
const ada = { id: ADA, name: 'Ada Park', agent: false };

const ROWS: readonly ProjectRow[] = [
  row('m1', { assignee: mine, category: 'SEO' }),
  row('m2', { assignee: mine, category: 'Branding', awaitingDecision: true }),
  row('a1', {
    assignee: ada,
    category: 'Branding',
    awaitingDecision: true,
    comments: { client: 1, mentions: 0, latest: null },
  }),
  row('a2', { assignee: ada, category: 'SEO' }),
];

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const open = async (props: Partial<Parameters<typeof ProjectsBoard>[0]> = {}): Promise<Mounted> => {
  mounted = await mount(
    <ProjectsBoard
      rows={ROWS}
      withheld={0}
      stages={[]}
      href={(each) => `/tasks/${each.key}`}
      now={NOW}
      width={1400}
      viewport={1480}
      viewer={ME}
      {...props}
    />,
  );
  return mounted;
};

const drawn = (board: Mounted): readonly string[] =>
  board.all('tbody tr[data-row]').map((each) => (each as HTMLElement).dataset['row'] ?? '');

/** One element by selector (the host's own query, not an array search). */
const one = (board: Mounted, selector: string): Element | null =>
  board.host.querySelector(selector);

const VIEWER = `.cbd__preset--viewer`;
const REVIEW = `.cbd__mode[data-mode="review"]`;

describe('the viewer preset, one click away, while every board opens on All tasks', () => {
  it('opens on every task, the viewer’s chip off and named for them', async () => {
    const board = await open();
    expect(one(board, VIEWER)?.classList.contains('is-on')).toBe(false);
    expect(one(board, VIEWER)?.textContent).toContain('Sam Reed');
    expect(drawn(board)).toStrictEqual(['m1', 'm2', 'a1', 'a2']);
  });

  it('a plain click narrows to the viewer’s own tasks, and a second clears it', async () => {
    const board = await open();
    await board.click(VIEWER);
    expect(one(board, VIEWER)?.classList.contains('is-on')).toBe(true);
    expect(drawn(board)).toStrictEqual(['m1', 'm2']);
    await board.click(VIEWER);
    expect(one(board, VIEWER)?.classList.contains('is-on')).toBe(false);
    expect(drawn(board)).toStrictEqual(['m1', 'm2', 'a1', 'a2']);
  });
});

it('draws no category chips: tags group the work now', async () => {
  const board = await open();
  expect(board.all('.cbd__preset--cat')).toStrictEqual([]);
});

describe('MP-5-12 Review mode drops assignee filters', () => {
  it('the overview receives only mode and category matches and reports their count', async () => {
    const board = await open({
      review: (rows) => <div data-overview>{rows.map((each) => each.name).join(', ')}</div>,
    });
    await board.click(REVIEW);
    expect(board.find('[data-overview]')?.textContent).toBe('Task m2, Task a1');
    expect(board.find('tbody')).toBeNull();
    await board.unmount();
    const seo = await open({
      address: new URLSearchParams({ f: 'category:"SEO"' }).toString(),
      review: (rows) => <div data-overview>{rows.map((each) => each.name).join(', ')}</div>,
    });
    await seo.click(REVIEW);
    expect(seo.find('[data-overview]')?.textContent).toBe('');
    expect(seo.text()).toContain('0 of them');
  });

  it('carries the live count, and narrows to the tasks waiting on the viewer with the viewer preset dropped', async () => {
    const board = await open();
    expect(one(board, `${REVIEW} .cbd__count`)?.textContent).toBe('2');
    expect(one(board, REVIEW)?.getAttribute('title')).toBe('2 waiting on your gate');
    await board.click(REVIEW);
    expect(one(board, REVIEW)?.getAttribute('aria-pressed')).toBe('true');
    expect(one(board, VIEWER)?.classList.contains('is-on')).toBe(false);
    expect(drawn(board)).toStrictEqual(['m2', 'a1']);
    await board.click(REVIEW);
    expect(drawn(board)).toStrictEqual(['m1', 'm2', 'a1', 'a2']);
  });

  it('with nothing waiting it says so, and the queue draws empty', async () => {
    const board = await open({ rows: ROWS.filter((each) => !each.awaitingDecision) });
    expect(one(board, `${REVIEW} .cbd__count`)?.textContent).toBe('0');
    expect(one(board, REVIEW)?.getAttribute('title')).toBe('Nothing waiting on your gate');
    await board.click(REVIEW);
    expect(drawn(board)).toStrictEqual([]);
    expect(board.text()).toContain('Nothing is waiting for your decision.');
  });
});

const task = (id: string, key: string, assignee: string | null, awaitingDecision: boolean) => ({
  id,
  key,
  title: `Task ${key}`,
  state: { id: `s-${key}`, key: 'active', label: 'Active', machineCategory: 'started' },
  assignee:
    assignee === null ? null : { personId: assignee, name: `Person ${assignee.slice(0, 4)}` },
  due: null,
  priority: null,
  completedAt: null,
  revision: 1,
  rank: { number: null, score: null, calc: 'not ranked: missing ease' },
  stage: null,
  clientSet: false,
  statePosition: 2000,
  awaitingDecision,
});

describe('MP-5-12 drawn from task.board through the Projects screen', () => {
  it('opens on every task and counts what waits on the viewer’s decision', async () => {
    const tasks = [
      task('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'TSK-1', ME, false),
      task('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'TSK-2', ADA, true),
      task('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'TSK-3', null, true),
    ];
    const fetch = (() =>
      Promise.resolve(
        json({ ok: true, tasks, changedAt: null, viewer: ME, withheld: 0 }),
      )) as unknown as typeof globalThis.fetch;
    const client = new OperationsClient({
      origin: '',
      businessKey: 'alpha',
      signedIn: true,
      fetch,
      newOperationId: () => 'operation-1',
    });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1480 });
    mounted = await mount(<Projects navigate={() => {}} client={client} grantKey="alpha:ada" />);
    await settle();
    expect(one(mounted, VIEWER)?.classList.contains('is-on')).toBe(false);
    expect(drawn(mounted)).toStrictEqual(tasks.map((each) => each.id));
    expect(one(mounted, `${REVIEW} .cbd__count`)?.textContent).toBe('2');
    await mounted.click(REVIEW);
    await settle();
    expect(mounted.all('.rec__title').map((title) => title.textContent)).toEqual([
      'Task TSK-2',
      'Task TSK-3',
    ]);
    expect(mounted.text()).toContain('2 waiting on you.');
    expect(drawn(mounted)).toEqual([]);
  });
});
