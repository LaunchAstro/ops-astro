// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, expect, it } from 'vitest';
import { ProjectsBoard } from '../../packages/ui/src/surfaces/ProjectsBoard.tsx';
import type { ProjectRow } from '../../packages/ui/src/board/projects.ts';
import { mount, type Mounted } from './mount.tsx';

const task = (id: string, category: string | null): ProjectRow => ({
  id,
  key: `T-${id}`,
  name: `Task ${id}`,
  rank: { number: null, calc: 'not ranked' },
  starred: false,
  client: null,
  assignee: { id: 'me', name: 'Sam', agent: false },
  due: null,
  completed: false,
  stage: null,
  status: 'Active',
  statusPosition: 1,
  waitReason: null,
  category,
  awaitingDecision: category === 'Branding',
  estimate: null,
  actual: null,
  comments: { client: 0, mentions: 0, latest: null },
});
const ROWS = [task('seo', 'SEO'), task('brand', 'Branding'), task('bare', null)];
const chip = (id: string) => `[data-preset="cat-${id}"]`;
const drawn = (view: Mounted) =>
  view.all('tbody tr[data-row]').map((row) => (row as HTMLElement).dataset['row']);
const selected = (view: Mounted) =>
  view.all('.cbd__preset--cat[aria-pressed="true"]').map((row) => row.getAttribute('aria-label'));

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const board = (address = '', rows = ROWS, onAddress?: (query: string) => void) => (
  <ProjectsBoard
    rows={rows}
    stages={[]}
    viewer="me"
    href={(row) => `/tasks/${row.key}`}
    width={1400}
    viewport={1480}
    address={address}
    now={new Date(2026, 11, 10)}
    {...(onAddress === undefined ? {} : { onAddress })}
  />
);

it('ordinary clicks select several services with OR matching, and clearing the last restores unlabelled tasks', async () => {
  view = await mount(board());
  await view.click(chip('seo'));
  expect(drawn(view)).toEqual(['seo']);
  await view.click(chip('branding'));
  expect(selected(view)).toEqual(['Branding', 'SEO']);
  expect(drawn(view)).toEqual(['seo', 'brand']);
  await view.click(chip('seo'));
  expect(selected(view)).toEqual(['Branding']);
  expect(drawn(view)).toEqual(['brand']);
  await view.click(chip('branding'));
  expect(selected(view)).toEqual([]);
  expect(drawn(view)).toEqual(['seo', 'brand', 'bare']);
});

it('service selection keeps the viewer and Review controls, and All tasks clears the whole view', async () => {
  view = await mount(board());
  await view.click('[data-preset="who-me"]');
  await view.click(chip('seo'));
  expect(view.find('[data-preset="who-me"]')?.getAttribute('aria-pressed')).toBe('true');
  await view.click('[data-mode="review"]');
  expect(drawn(view)).toEqual([]);
  await view.click(chip('branding'));
  expect(view.find('[data-mode="review"]')?.getAttribute('aria-pressed')).toBe('true');
  expect(view.find('[data-mode="review"] .cbd__count')?.textContent).toBe('1');
  expect(drawn(view)).toEqual(['brand']);
  await view.click('[data-preset="all"]');
  expect(selected(view)).toEqual([]);
  expect(view.find('[data-mode="review"]')?.getAttribute('aria-pressed')).toBe('false');
  expect(view.find('[data-preset="all"]')?.getAttribute('aria-pressed')).toBe('true');
  expect(drawn(view)).toEqual(['seo', 'brand', 'bare']);
});

it('an empty service filter survives an address reload and admits only that service after a refresh', async () => {
  let address = '';
  view = await mount(
    board('', ROWS, (query) => {
      address = query;
    }),
  );
  await view.click(chip('admin'));
  expect(drawn(view)).toEqual([]);
  expect(new URLSearchParams(address).get('f')).toBe('category:"Admin"');
  await view.unmount();
  view = await mount(board(address));
  expect(selected(view)).toEqual(['Admin']);
  expect(drawn(view)).toEqual([]);
  await view.render(board(address, [...ROWS, task('admin', 'Admin')]));
  expect(selected(view)).toEqual(['Admin']);
  expect(drawn(view)).toEqual(['admin']);
});
