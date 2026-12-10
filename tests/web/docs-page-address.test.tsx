// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, expect, it } from 'vitest';
import { follow, layout } from './frame-support.tsx';
import { settle } from './mp-2-1-support.tsx';
import { back, docsWorld, signIn } from './docs-address-world.tsx';

let undo = () => {};
beforeEach(() => {
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/docs/');
  undo = layout();
});
afterEach(() => undo());

it('choosing a Docs page writes its address and reload opens that page', async () => {
  const world = await docsWorld();
  await world.view.click('[data-page-id="one"]');
  await settle();
  expect(window.location.search).toBe('?page=one');
  expect(world.view.find('article')?.textContent).toContain('alpha one');
  await world.reload();
  expect(world.view.find('article')?.textContent).toContain('alpha one');
});

it('a pasted page address opens the named Docs page', async () => {
  const world = await docsWorld('/docs/?page=two');
  expect(world.view.find('article')?.textContent).toContain('alpha two');
  expect(world.reads).toContainEqual({ business: 'alpha', page: 'two' });
});

it('a dock page choice stays in the dock and never rewrites the tab address', async () => {
  const world = await docsWorld('/docs/?page=one');
  await world.view.click('.dock__tab[data-panel="notes"]');
  await settle();
  await world.view.click('[aria-label="Docs dock"] [data-page-id="two"]');
  await settle();
  expect(window.location.search).toBe('?page=one');
  expect(world.view.find('[aria-label="Docs dock"] article')?.textContent).toContain('alpha two');
  expect(world.view.find('main article')?.textContent).toContain('alpha one');
});

it.each(['absent', 'open', 'closed'] as const)(
  'a business switch clears the page address and Back cannot reopen it with a dock %s',
  async (dock) => {
    window.sessionStorage.setItem(
      'ops-astro.return-to',
      JSON.stringify({
        address: '/docs/?page=one',
        businessKey: 'bravo',
        code: 'AUTH_SESSION_EXPIRED',
      }),
    );
    const world = await docsWorld('/sign-in', false);
    await signIn(world.view, 'ada@example.test');
    await follow(world.view, '.rail__item[href="/docs/"]');
    await settle();
    await world.view.click('[data-page-id="one"]');
    await world.view.click('[data-page-id="two"]');
    await settle();
    if (dock !== 'absent') {
      await world.view.click('.dock__tab[data-panel="notes"]');
      await settle();
      if (dock === 'closed') await world.view.click('[aria-label="Close Docs"]');
    }
    await follow(world.view, '.rail__item[href="/projects/"]');
    await settle();
    const before = world.reads.length;
    await world.view.click('[data-switch="held-address"]');
    await settle();
    expect(world.sessions.session?.businessKey).toBe('bravo');
    expect(window.location.pathname + window.location.search).toBe('/docs/');
    expect(world.view.text()).toContain('Choose a page.');
    expect(world.reads.slice(before)).toEqual([]);
    await back();
    await back();
    expect(window.location.pathname + window.location.search).toBe('/docs/');
    expect(world.reads.slice(before)).toEqual([]);
  },
);

it('signing in as another person and going Back never reopens the previous person’s page', async () => {
  const world = await docsWorld('/docs/?page=one');
  await world.view.click('[data-page-id="two"]');
  await settle();
  await world.view.click('.who__trigger');
  await world.view.click('.who__menu button[role="menuitem"]');
  await signIn(world.view, 'bea@example.test');
  const before = world.reads.length;
  await back();
  await back();
  expect(window.location.pathname + window.location.search).toBe('/docs/');
  expect(world.sessions.session?.email).toBe('bea@example.test');
  expect(world.view.text()).toContain('Choose a page.');
  expect(world.reads.slice(before)).toEqual([]);
});
