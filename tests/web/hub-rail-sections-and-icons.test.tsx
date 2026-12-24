// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #3271 (Nathan, 50bf): the Hub's left rail reads My dashboard, Agency (with
// Portfolio and Executive under it), Tasks, Clients, Connections & signal,
// Docs and Settings, each with its own icon beside its label. Chat is off the
// top of the rail (the chat dock sits at its foot) and its address still lands.
// #3408 then left Agency and Connections & signal off the rail for now
// (OFF_THE_RAIL): their addresses still open, with their tabs.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { matchRoute } from '../../apps/web/src/routes.ts';
import { pageAt } from '../../apps/web/src/manifest.ts';
import { OFF_THE_RAIL, open, railSections } from './mp-2-1-support.tsx';

const shellCss = readFileSync(resolve('packages/ui/src/styles/3-shell.css'), 'utf8');

it('lists the sections in order, with Agency and Connections & signal off the rail and no Chat', async () => {
  expect([...OFF_THE_RAIL]).toStrictEqual(['dashboard', 'connections']);
  const { view } = await open('/tasks/');
  const items = view.all('.rail .rail__group a.rail__item');
  expect(items.map((item) => item.querySelector('.rail__label')?.textContent)).toStrictEqual([
    'My dashboard',
    'Tasks',
    'Clients',
    'Docs',
    'Settings',
  ]);
  expect(items.map((item) => item.getAttribute('href'))).toStrictEqual([
    '/me/notifications/',
    '/tasks/',
    '/clients/',
    '/docs/',
    '/settings',
  ]);
  expect(items.map((item) => item.getAttribute('href'))).toStrictEqual(
    railSections().map((section) => section.path),
  );
  expect(view.find('.rail a.rail__item[data-lit] .rail__label')?.textContent).toBe('Tasks');
  await view.unmount();
});

it('still opens Agency, off the rail, with Portfolio and Executive as its tabs', async () => {
  for (const address of ['/dashboard/', '/dashboard/executive/']) {
    // oxlint-disable-next-line no-await-in-loop
    const { view } = await open(address);
    expect(view.find('.rail a.rail__item[data-lit]'), address).toBeNull();
    expect(view.find('.rail a.rail__item[href="/dashboard/"]'), address).toBeNull();
    expect(
      view.all('[data-tabs] a[href]').map((tab) => tab.textContent),
      address,
    ).toStrictEqual(['Portfolio', 'Executive']);
    // oxlint-disable-next-line no-await-in-loop
    await view.unmount();
  }
});

it('gives each section on the rail its own icon, My dashboard a home', async () => {
  const { view } = await open('/tasks/');
  const glyphs = view
    .all('.rail .rail__group a.rail__item')
    .map((item) => item.querySelector<HTMLElement>('.rail__icon')?.dataset['glyph']);
  expect(glyphs).toStrictEqual(['home', 'briefcase', 'users', 'document', 'settings-sliders']);
  expect(new Set(glyphs).size).toBe(glyphs.length);
  await view.unmount();
});

it('shows the icons in the open rail, not only once it folds', () => {
  const block = /(?:^|\n|\})\s*\.rail__icon\s*\{([^}]*)\}/u.exec(shellCss)?.[1] ?? '';
  expect(block).not.toMatch(/display:\s*none/u);
  expect(block).toMatch(/width:\s*16px/u);
});

it('keeps the chat address landing on the chat page, off the rail', () => {
  expect(matchRoute('/chat')?.id).toBe('agency:chat');
  expect(pageAt('/chat')?.page.id).toBe('agency:utility/chat');
});
