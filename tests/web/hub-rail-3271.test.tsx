// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #3271 (Nathan, 50bf): the Hub's left rail reads My dashboard, Agency (with
// Portfolio and Executive under it), Tasks, Clients, Connections & signal,
// Docs and Settings, each with its own icon beside its label. Chat is off the
// top of the rail (the chat dock sits at its foot) and its address still lands.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { matchRoute } from '../../apps/web/src/routes.ts';
import { pageAt } from '../../apps/web/src/manifest.ts';
import { open } from './mp-2-1-support.tsx';

const shellCss = readFileSync(resolve('packages/ui/src/styles/3-shell.css'), 'utf8');

it('#3271 lists the sections in order, Agency in place of Dashboard and no Chat', async () => {
  const { view } = await open('/dashboard/');
  const items = view.all('.rail .rail__group a.rail__item');
  expect(items.map((item) => item.querySelector('.rail__label')?.textContent)).toStrictEqual([
    'My dashboard',
    'Agency',
    'Tasks',
    'Clients',
    'Connections & signal',
    'Docs',
    'Settings',
  ]);
  expect(items.map((item) => item.getAttribute('href'))).toStrictEqual([
    '/me/notifications/',
    '/dashboard/',
    '/tasks/',
    '/clients/',
    '/connections/',
    '/docs/',
    '/settings',
  ]);
  expect(view.find('.rail a.rail__item[data-lit] .rail__label')?.textContent).toBe('Agency');
  await view.unmount();
});

it('#3271 puts Portfolio and Executive under Agency', async () => {
  const { view } = await open('/dashboard/executive/');
  expect(view.find('.rail a.rail__item[data-lit] .rail__label')?.textContent).toBe('Agency');
  expect(view.all('[data-tabs] a[href]').map((tab) => tab.textContent)).toStrictEqual([
    'Portfolio',
    'Executive',
  ]);
  await view.unmount();
});

it('#3271 gives each section its own icon, My dashboard a home', async () => {
  const { view } = await open('/dashboard/');
  const glyphs = view
    .all('.rail .rail__group a.rail__item')
    .map((item) => item.querySelector<HTMLElement>('.rail__icon')?.dataset['glyph']);
  expect(glyphs).toStrictEqual([
    'home',
    'apps',
    'briefcase',
    'users',
    'plug',
    'document',
    'settings-sliders',
  ]);
  await view.unmount();
});

it('#3271 shows the icons in the open rail, not only once it folds', () => {
  const block = /(?:^|\n|\})\s*\.rail__icon\s*\{([^}]*)\}/u.exec(shellCss)?.[1] ?? '';
  expect(block).not.toMatch(/display:\s*none/u);
  expect(block).toMatch(/width:\s*16px/u);
});

it('#3271 keeps the chat address landing on the chat page, off the rail', () => {
  expect(matchRoute('/chat')?.id).toBe('agency:chat');
  expect(pageAt('/chat')?.page.id).toBe('agency:utility/chat');
});
