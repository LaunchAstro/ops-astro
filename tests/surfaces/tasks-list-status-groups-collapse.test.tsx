// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The Tasks list's status groups as the team asked for them: Active, Needs
// review, Waiting on client, On hold, Complete, in that order whatever order
// the read lists them; each heading collapses and expands its group, a
// collapsed group shows its heading and its task count only, Complete starts
// collapsed, and the person's choices come back after a reload. The Client
// column stays on one line, cut off, with the full name on hover.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Projects } from '../../apps/web/src/screens/Projects.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, settle, type Mounted } from './mount.tsx';

const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

const id = (n: number): string => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;

const task = (n: number, label: string, position: number) => ({
  id: id(n),
  key: `TSK-${n}`,
  title: `Task ${n}`,
  state: { id: `s-${label}`, key: label.toLowerCase(), label, machineCategory: 'started' },
  assignee: null,
  due: null,
  priority: null,
  completedAt: null,
  revision: 1,
  rank: { number: null, score: null, calc: 'not ranked: missing ease' },
  stage: null,
  clientSet: false,
  statePosition: position,
  waitReason: null,
  awaitingDecision: false,
});

// Listed backwards, and with the workflow's own positions putting Needs review first.
const TASKS = [
  task(1, 'Complete', 5000),
  task(2, 'On hold', 4000),
  task(3, 'Waiting on client', 3000),
  task(4, 'Active', 2000),
  task(5, 'Needs review', 1000),
  task(6, 'Active', 2000),
];

let mounted: Mounted | undefined;
beforeEach(() => {
  sessionStorage.clear();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  sessionStorage.clear();
});

async function screen(tasks: readonly unknown[] = TASKS): Promise<Mounted> {
  await mounted?.unmount();
  const fetch = (() =>
    Promise.resolve(
      json({ ok: true, tasks, changedAt: null, withheld: 0 }),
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
  return mounted;
}

const banners = (board: Mounted): readonly string[] =>
  board.all('tbody tr.cbd__grp .cbd__grpb').map((each) => each.firstChild?.textContent ?? '');
const rowsUnder = (board: Mounted, group: string): readonly string[] => {
  const drawn: string[] = [];
  let current = '';
  for (const tr of board.all('tbody tr')) {
    const el = tr as HTMLElement;
    if (el.classList.contains('cbd__grp')) current = el.dataset['grp'] ?? '';
    else if (current === group) drawn.push(el.dataset['row'] ?? '');
  }
  return drawn;
};
const toggle = (group: string): string => `tr.cbd__grp[data-grp="${group}"] [data-group-toggle]`;

describe('status groups in the team’s order', () => {
  it('runs Active, Needs review, Waiting on client, On hold, Complete, whatever the read’s order', async () => {
    const board = await screen();
    expect(banners(board)).toStrictEqual([
      'Active',
      'Needs review',
      'Waiting on client',
      'On hold',
      'Complete',
    ]);
  });
});

describe('each group collapses, and the choice is kept', () => {
  it('Complete starts collapsed: its heading and count only', async () => {
    const board = await screen();
    expect(rowsUnder(board, 'Complete')).toStrictEqual([]);
    expect(board.host.querySelector(toggle('Complete'))?.getAttribute('aria-expanded')).toBe(
      'false',
    );
    expect(board.find('tr.cbd__grp[data-grp="Complete"] .cbd__grpn')?.textContent).toBe('1');
    expect(rowsUnder(board, 'Active')).toStrictEqual([id(4), id(6)]);
    expect(board.host.querySelector(toggle('Active'))?.getAttribute('aria-expanded')).toBe('true');
    expect(board.find('tr.cbd__grp[data-grp="Active"] .cbd__grpn')).toBeNull();
  });

  it('collapsing On hold hides its tasks; a reload keeps it and Complete collapsed; expanding shows them again', async () => {
    let board = await screen();
    await board.click(toggle('On hold'));
    expect(rowsUnder(board, 'On hold')).toStrictEqual([]);
    expect(board.find('tr.cbd__grp[data-grp="On hold"] .cbd__grpn')?.textContent).toBe('1');
    board = await screen();
    expect(rowsUnder(board, 'On hold')).toStrictEqual([]);
    expect(rowsUnder(board, 'Complete')).toStrictEqual([]);
    await board.click(toggle('On hold'));
    await board.click(toggle('Complete'));
    expect(rowsUnder(board, 'On hold')).toStrictEqual([id(2)]);
    expect(rowsUnder(board, 'Complete')).toStrictEqual([id(1)]);
    board = await screen();
    // Complete stays open once the person has opened it.
    expect(rowsUnder(board, 'On hold')).toStrictEqual([id(2)]);
    expect(rowsUnder(board, 'Complete')).toStrictEqual([id(1)]);
  });

  it('a heading is a button that says what it does', async () => {
    const board = await screen();
    const button = board.host.querySelector(toggle('Active'));
    expect(button?.tagName).toBe('BUTTON');
    expect(button?.getAttribute('aria-label')).toBe('Collapse Active');
    expect(board.host.querySelector(toggle('Complete'))?.getAttribute('aria-label')).toBe(
      'Expand Complete',
    );
  });
});

describe('the Client column on one line', () => {
  it('cuts a long client name off on one line and shows it whole on hover', async () => {
    const long = 'Demo Harbour Physiotherapy and Sports Rehabilitation';
    const board = await screen([
      { ...task(7, 'Active', 2000), clientSet: true, client: { clientId: 'c-1', name: long } },
      // A second client, so the column is drawn (one client alone hides it).
      { ...task(8, 'Active', 2000), clientSet: true, client: { clientId: 'c-2', name: 'Ridge' } },
    ]);
    // The cell's words sit in one clipped span carrying the full name.
    const cell = board
      .all('td[data-key="client"] .cbd__clip')
      .find((each) => each.textContent === long);
    expect(cell?.getAttribute('title')).toBe(long);
  });

  it('the clip is one line with an ellipsis, never wrapping', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync('packages/ui/src/styles/4-board.css', 'utf8');
    const rule = /(?:^|\n)\.cbd__clip\s*\{([^}]*)\}/u.exec(css)?.[1] ?? '';
    expect(rule).toMatch(/white-space:\s*nowrap/u);
    expect(rule).toMatch(/text-overflow:\s*ellipsis/u);
    expect(rule).toMatch(/overflow:\s*hidden/u);
  });
});
