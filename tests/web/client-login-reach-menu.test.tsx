// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { act } from 'react';
import { expect, it } from 'vitest';
import { CLIENT_PAGES, PAGES } from '../../apps/web/src/manifest.ts';
import { clientFrameAt } from '../../apps/web/src/route-views.tsx';
import { ROUTES, matchRoute, type RouteId } from '../../apps/web/src/routes.ts';
import { open, silent } from './mp-2-1-support.tsx';

const CLIENT = '0b6c1f4e-2d0a-4c51-9a55-6f1b1d0e7a01';
const PORTAL = { client: { id: CLIENT, name: 'Harbour Physio' } };
const paths = [
  `/portal/${CLIENT}/brand-voice/`,
  `/portal/${CLIENT}/brand-voice/references/`,
  `/portal/${CLIENT}/website/`,
  `/portal/${CLIENT}/brand-voice/roadmap/`,
  `/portal/${CLIENT}/voice/`,
];
const seed = {
  'ops-astro.session': JSON.stringify({
    businessKey: 'alpha',
    email: 'client@example.test',
    portal: PORTAL,
  }),
};

it('offers exactly the five own-client pages and marks the current page after following each link', async () => {
  const page = await open(paths[0]!, { businessKey: null, seed, fetch: silent });
  const links = () => page.view.all('nav[aria-label="Your pages"] a');
  expect(links().map((link) => link.getAttribute('href'))).toEqual(paths);
  for (const path of paths) {
    // oxlint-disable-next-line no-await-in-loop -- one browser follows the menu in order
    await page.view.click(`nav[aria-label="Your pages"] a[href="${path}"]`);
    expect(page.view.find('[data-outcome="denied"]'), path).toBeNull();
    expect(
      links()
        .filter((link) => link.getAttribute('aria-current') === 'page')
        .map((link) => link.getAttribute('href')),
    ).toEqual([path]);
  }
  expect(page.view.find('nav.rail, .dock, .faceswitch')).toBeNull();
  expect(page.view.text()).toContain(PORTAL.client.name);
  expect(page.view.text()).toContain('Sign out');
});

it('leaves modified navigation to the browser', async () => {
  const page = await open(paths[0]!, { businessKey: null, seed, fetch: silent });
  const link = page.view.find(`nav[aria-label="Your pages"] a[href="${paths[1]}"]`);
  expect(link).not.toBeNull();
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
  await act(() => {
    link?.dispatchEvent(event);
  });
  expect(event.defaultPrevented).toBe(false);
  expect(page.seen).toEqual([]);
});

it('offers no client links and starts no read when the session has no client', async () => {
  const sent: string[] = [];
  const page = await open(paths[0]!, {
    businessKey: null,
    seed: {
      'ops-astro.session': JSON.stringify({
        businessKey: 'alpha',
        email: 'client@example.test',
        portal: { client: null },
      }),
    },
    fetch: (input) => {
      sent.push(String(input));
      return silent(input);
    },
  });
  expect(page.view.find('[data-outcome="denied"]')).not.toBeNull();
  expect(page.view.all('nav[aria-label="Your pages"] a')).toHaveLength(0);
  expect(sent).toEqual([]);
});

it.each(paths)('refuses a null client even at an admitted page: %s', (path) => {
  expect(clientFrameAt(path, { client: null }).refused).toBe(true);
});

const OTHER = '7d1e4a52-8c3b-4f06-b1a9-2e5c7f9d0b13';
const ANY_ID = 'c4a8e2f1-5b7d-4e93-a061-3f2d8b9c6e45';

/** A route's path with its client filled as `client` and any other identifier made up. */
const at = (path: string, client: string): string =>
  path.replace(':client', client).replaceAll(/:[a-zA-Z]+/gu, ANY_ID);

it('refuses every address in the registry and the manifest but its five own pages and the public pages', () => {
  const routes = Object.entries(ROUTES) as [RouteId, (typeof ROUTES)[RouteId]][];
  expect(routes.length).toBeGreaterThan(20);
  const opened: RouteId[] = [];
  for (const [id, route] of routes) {
    for (const client of [CLIENT, OTHER]) {
      const address = at(route.path, client);
      const own = client === CLIENT && (CLIENT_PAGES as readonly string[]).includes(id);
      const matched = matchRoute(address)?.id === id;
      const isPublic = matched && !route.authenticated && id !== 'agency:sign-in';
      expect(clientFrameAt(address, PORTAL).refused, address).toBe(!own && !isPublic);
      if (!clientFrameAt(address, PORTAL).refused) opened.push(id);
    }
  }
  for (const page of PAGES) {
    const address = at(page.path, OTHER);
    const route = routes.find(([, r]) => at(r.path, OTHER) === address)?.[1];
    if (route === undefined || route.authenticated) {
      expect(clientFrameAt(address, PORTAL).refused, address).toBe(true);
    }
  }
  expect(opened.filter((id) => ROUTES[id].authenticated).toSorted()).toEqual(
    [...CLIENT_PAGES].toSorted(),
  );
});
