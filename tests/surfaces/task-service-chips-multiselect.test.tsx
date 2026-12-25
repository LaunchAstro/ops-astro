// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only

import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { TASK_CATEGORIES } from '../../packages/core-wire/src/index.ts';
import { ProjectsBoard } from '../../packages/ui/src/surfaces/ProjectsBoard.tsx';
import type { ProjectRow } from '../../packages/ui/src/board/projects.ts';
import { mount, type Mounted } from './mount.tsx';
import { row as projectRow } from './project-row-fixture.ts';

const task = (id: string, category: string): ProjectRow =>
  projectRow(id, {
    assignee: { id: 'me', name: 'Sam', agent: false },
    category,
    awaitingDecision: category === 'Branding',
  });
const ROWS = [task('seo', 'SEO'), task('brand', 'Branding'), projectRow('bare')];
const category = (label: string) =>
  `#cbd-menu:not([hidden]) button[data-add='category:"${label}"']`;

async function openCategories(view: Mounted) {
  await view.click('[data-funnel]');
  await view.click('#cbd-menu:not([hidden]) [data-showall]');
}

async function shiftClick(view: Mounted, label: string) {
  const button = view.host.querySelector(category(label));
  if (!button) throw new Error(`Missing category ${label}`);
  await act(() => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
  });
}

const drawn = (view: Mounted) =>
  view.all('tbody tr[data-row]').map((row) => (row as HTMLElement).dataset['row']);
const selected = (view: Mounted) =>
  view
    .all('#cbd-menu:not([hidden]) button[data-add^="category:"][aria-pressed="true"]')
    .map((row) => row.textContent);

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

it('Filters offers all nine categories even when no task has one', async () => {
  view = await mount(board('', [projectRow('bare')]));
  await openCategories(view);
  const options = view.all('#cbd-menu:not([hidden]) button[data-add^="category:"]');
  expect(options).toHaveLength(9);
  expect(options.map((option) => option.textContent)).toEqual(
    TASK_CATEGORIES.list().map((one) => one.label),
  );
  for (const option of options) {
    expect(option.getAttribute('aria-pressed')).toBe('false');
    expect(option.getAttribute('aria-hidden')).not.toBe('true');
    expect(option.matches(':disabled, [hidden]')).toBe(false);
  }
});

it('Shift-click toggles categories with OR matching, and clearing the last restores unlabelled tasks', async () => {
  view = await mount(board());
  expect(view.all('[data-preset^="cat-"]')).toHaveLength(0);
  await openCategories(view);
  await view.click(category('SEO'));
  expect(selected(view)).toEqual(['SEO']);
  expect(drawn(view)).toEqual(['seo']);
  await shiftClick(view, 'Branding');
  expect(selected(view)).toEqual(['Branding', 'SEO']);
  expect(drawn(view)).toEqual(['seo', 'brand']);
  await shiftClick(view, 'SEO');
  expect(selected(view)).toEqual(['Branding']);
  expect(drawn(view)).toEqual(['brand']);
  await view.click(category('Branding'));
  expect(selected(view)).toEqual([]);
  expect(drawn(view)).toEqual(['seo', 'brand', 'bare']);
});

it('Escape returns focus to Filters and leaves the selected category removable', async () => {
  view = await mount(board());
  const funnel = view.find('[data-funnel]');
  expect(funnel?.getAttribute('aria-label')).toBe('Filters');
  await view.click('[data-funnel]');
  expect(funnel?.getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement).toBe(view.find('#cbd-menu-q'));
  await view.type('#cbd-menu-q', 'SEO');
  await view.click(category('SEO'));
  expect(selected(view)).toEqual(['SEO']);
  const seo = view.host.querySelector<HTMLButtonElement>(category('SEO'));
  seo?.focus();
  expect(document.activeElement).toBe(seo);
  await act(() => {
    seo?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(document.activeElement).toBe(funnel);
  expect(funnel?.getAttribute('aria-expanded')).toBe('false');
  expect(funnel?.getAttribute('aria-label')).toBe('Filters, 1 on that this bar does not show');
  expect(drawn(view)).toEqual(['seo']);
  await view.click('button[aria-label="Remove SEO"]');
  expect(funnel?.getAttribute('aria-label')).toBe('Filters');
  expect(drawn(view)).toEqual(['seo', 'brand', 'bare']);
});

it('category filters combine with the viewer and Review controls, and All tasks clears the whole view', async () => {
  view = await mount(board());
  await view.click('[data-preset="who-me"]');
  expect(drawn(view)).toEqual(['seo', 'brand']);
  await openCategories(view);
  await shiftClick(view, 'SEO');
  expect(selected(view)).toEqual(['SEO']);
  await view.click('[data-funnel]');
  expect(view.find('[data-preset="who-me"]')?.getAttribute('aria-pressed')).toBe('true');
  await view.click('[data-mode="review"]');
  expect(drawn(view)).toEqual([]);
  expect(view.find('[data-preset="who-me"]')?.getAttribute('aria-pressed')).toBe('false');
  await view.click('[data-funnel]');
  await shiftClick(view, 'Branding');
  expect(selected(view)).toEqual(['Branding', 'SEO']);
  await view.click('[data-funnel]');
  expect(view.find('[data-mode="review"]')?.getAttribute('aria-pressed')).toBe('true');
  expect(view.find('[data-mode="review"] .cbd__count')?.textContent).toBe('1');
  expect(drawn(view)).toEqual(['brand']);
  await view.click('[data-preset="all"]');
  await view.click('[data-funnel]');
  expect(view.host.querySelector(category('SEO'))?.getAttribute('aria-pressed')).toBe('false');
  expect(view.host.querySelector(category('Branding'))?.getAttribute('aria-pressed')).toBe('false');
  expect(selected(view)).toEqual([]);
  expect(view.find('[data-mode="review"]')?.getAttribute('aria-pressed')).toBe('false');
  expect(view.find('[data-preset="all"]')?.getAttribute('aria-pressed')).toBe('true');
  expect(drawn(view)).toEqual(['seo', 'brand', 'bare']);
});

it('an empty category filter survives an address reload and admits only that category after a refresh', async () => {
  let address = '';
  view = await mount(
    board('', ROWS, (query) => {
      address = query;
    }),
  );
  await openCategories(view);
  await view.click(category('Admin'));
  expect(selected(view)).toEqual(['Admin']);
  expect(drawn(view)).toEqual([]);
  expect(new URLSearchParams(address).get('f')).toBe('category:"Admin"');
  await view.unmount();
  view = await mount(board(address));
  await view.click('[data-funnel]');
  expect(selected(view)).toEqual(['Admin']);
  expect(drawn(view)).toEqual([]);
  await view.render(board(address, [...ROWS, task('admin', 'Admin')]));
  expect(selected(view)).toEqual(['Admin']);
  expect(drawn(view)).toEqual(['admin']);
});
