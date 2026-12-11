// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { act } from 'react';
import { expect, it } from 'vitest';
import { clientFrameAt } from '../../apps/web/src/route-views.tsx';
import { open, silent } from './mp-2-1-support.tsx';

const CLIENT = '0b6c1f4e-2d0a-4c51-9a55-6f1b1d0e7a01';
const PORTAL = { client: { id: CLIENT, name: 'Harbour Physio' } };
const paths = [
  `/portal/${CLIENT}/brand-voice/`,
  `/portal/${CLIENT}/brand-voice/references/`,
  `/portal/${CLIENT}/website/`,
  `/portal/${CLIENT}/brand-voice/roadmap/`,
];
const seed = {
  'ops-astro.session': JSON.stringify({
    businessKey: 'alpha',
    email: 'client@example.test',
    portal: PORTAL,
  }),
};

it('offers exactly the four own-client pages and marks the current page after following each link', async () => {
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
