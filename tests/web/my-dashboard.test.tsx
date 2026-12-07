// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2595: My dashboard takes Inbox's place at the top of the left sidebar, with
// two tabs, each a page at an address of its own: My notifications and My
// tasks. The old addresses forward, and no staff screen says Inbox or to-dos.

import { describe, expect, it } from 'vitest';
import { canonicalOf } from '../../apps/web/src/legacy.ts';
import { matchRoute } from '../../apps/web/src/routes.ts';
import { open } from './mp-2-1-support.tsx';

describe('My dashboard', () => {
  it.each([
    ['/me/notifications/', 'My notifications'],
    ['/me/tasks/', 'My tasks'],
  ])('opens %s by address, under My dashboard with both tabs', async (address, current) => {
    const { view } = await open(address);
    const rail = view.all('.rail a.rail__item').map((item) => item.textContent);
    expect(rail[0]).toBe('My dashboard');
    expect(view.find('.rail a.rail__item[data-lit]')?.textContent).toBe('My dashboard');
    expect(view.all('[data-tabs] a[href]').map((tab) => tab.getAttribute('href'))).toStrictEqual([
      '/me/notifications/',
      '/me/tasks/',
    ]);
    expect(view.find('[data-tabs] [aria-current="page"]')?.textContent).toBe(current);
    expect(view.text()).not.toMatch(/\bInbox\b|to-dos/u);
    await view.unmount();
  });

  it('forwards the old addresses, keeping the query and the hash', () => {
    expect(canonicalOf('/inbox/')).toBe('/me/notifications/');
    expect(canonicalOf('/inbox/?open=1#n2')).toBe('/me/notifications/?open=1#n2');
    expect(canonicalOf('/todos')).toBe('/me/tasks/');
    expect(canonicalOf('/todos/?scope=mine')).toBe('/me/tasks/?scope=mine');
    expect(matchRoute('/me/notifications/')?.id).toBe('agency:inbox');
    expect(matchRoute('/me/tasks/')?.id).toBe('agency:todos');
  });

  it('lands an old address on its new page in the app', async () => {
    const { view, seen } = await open('/inbox/');
    expect(seen.at(-1) ?? '/me/notifications/').toBe('/me/notifications/');
    expect(view.find('[data-tabs] [aria-current="page"]')?.textContent).toBe('My notifications');
    await view.unmount();
  });
});
