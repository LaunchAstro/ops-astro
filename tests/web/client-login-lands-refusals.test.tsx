// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* eslint-disable max-lines-per-function -- one landed client walks every address in turn */
//
// A client's login, landed on its questionnaire, types other addresses: every
// portal address the manifest and the registry answer, for its own client, a
// client of its own business and a client of another business; the agency's
// pages; the client workspace's pages; the sign-in page; an unknown address.
// Each draws the one shared refusal, names neither that client nor that
// business, offers no rail or tab, and sends no read at all. Only its own
// onboarding addresses open. Two logins of two businesses walk it. Over
// the real API; every name and address is made up.

// Sequential on purpose: one tab, one address at a time.
// oxlint-disable no-await-in-loop

import { afterEach, describe, expect, it } from 'vitest';
import { PAGES } from '../../apps/web/src/manifest.ts';
import { ROUTES } from '../../apps/web/src/routes.ts';
import { serverUrl } from '../acceptance/world.ts';
import { useSignInWorld } from '../api/sign-in-world.ts';
import { browser, person, until } from './sign-in-page-world.tsx';
import {
  aMoment,
  clientOf,
  openApp,
  operationsSince,
  seatedAt,
  signedInAs,
  type Opened,
} from './client-login-lands-world.tsx';
import { filled } from './mp-2-1-support.tsx';

useSignInWorld('clientrefused');

let opened: Opened | null = null;
afterEach(async () => {
  await opened?.view.unmount();
  opened = null;
  window.sessionStorage.clear();
});

const OWN_PAGES = {
  [ROUTES['portal:brand-voice'].path]: 'brand-voice',
  [ROUTES['portal:brand-voice-references'].path]: 'brand-voice-references',
  [ROUTES['portal:website'].path]: 'website-onboarding',
  [ROUTES['portal:brand-voice-roadmap'].path]: 'roadmap-results',
};

/** Every portal address the application answers, the manifest's and the registry's, once each. */
const PORTAL = [
  ...new Set([
    ...PAGES.filter((page) => page.namespace === 'portal').map((page) => page.path),
    ...Object.values(ROUTES)
      .filter((route) => route.namespace === 'portal')
      .map((route) => route.path),
  ]),
];

/** The addresses outside the portal a client's login is refused. */
const ELSEWHERE = (own: string, other: string): readonly string[] => [
  `/clients/${own}/`,
  `/clients/${other}/`,
  '/tasks/',
  '/clients/',
  '/settings/',
  '/settings/access/',
  '/docs/',
  '/inbox/',
  '/dashboard/',
  '/onboarding/',
  '/sign-in',
  '/portal/',
  '/no-such-page/',
];

/** Walk every address: only the four onboarding pages for `own` open. */
async function walk(
  page: Opened,
  using: ReturnType<typeof browser>,
  own: string,
  others: readonly string[],
): Promise<void> {
  const addresses = [
    ...PORTAL.flatMap((path) => [own, ...others].map((client) => filled(path, client))),
    ...ELSEWHERE(own, others[0] ?? own),
  ];
  for (const address of addresses) {
    const from = using.sent.length;
    await page.go(address);
    await aMoment(100);
    const screen = Object.entries(OWN_PAGES).find(([path]) => address === filled(path, own))?.[1];
    if (screen !== undefined) {
      await until(() => page.view.find(`[data-screen="${screen}"]`) !== null, 'its own opens');
      if (screen === 'brand-voice') {
        await until(() => page.view.find('[data-ai-permission]') !== null, 'its permission loads');
      }
      expect(page.view.find('[data-outcome="denied"]'), address).toBeNull();
      continue;
    }
    const refusal = page.view.find('[data-outcome="denied"]');
    expect(refusal, address).not.toBeNull();
    expect(page.view.find('[data-screen]'), address).toBeNull();
    expect(refusal?.textContent, address).not.toContain('Saltwater');
    expect(refusal?.textContent, address).not.toContain('Ridgeline');
    expect(refusal?.textContent, address).not.toContain('Harbour');
    expect(page.view.find('nav.rail'), address).toBeNull();
    expect(page.view.find('.tabrow, [role="tablist"]'), address).toBeNull();
    expect(operationsSince(using, from), address).toStrictEqual([]);
  }
}

describe.skipIf(serverUrl === undefined)('a client login is refused everywhere else', () => {
  it('MP-11-1 portal isolation: two logins of two businesses walk every portal address; only their four onboarding pages open', async () => {
    expect(PORTAL.length).toBeGreaterThan(20);
    for (const path of Object.keys(OWN_PAGES)) expect(PORTAL).toContain(path);
    const cal = person();
    const ben = person();
    const own = await seatedAt('alpha', await clientOf('alpha', 'Harbour Physio'), cal);
    const sibling = await clientOf('alpha', 'Saltwater Surf');
    const theirs = await seatedAt('bravo', await clientOf('bravo', 'Ridgeline Roofing'), ben);

    const first = browser([cal]);
    opened = await openApp(first);
    await signedInAs(opened, cal);
    const page = opened;
    await until(() => page.view.find('[data-screen="brand-voice"]') !== null, 'it lands');
    await until(() => page.view.find('[data-ai-permission]') !== null, 'its permission loads');
    await walk(page, first, own.clientId, [sibling, theirs.clientId]);
    await page.view.unmount();
    window.sessionStorage.clear();

    const second = browser([ben]);
    opened = await openApp(second);
    await signedInAs(opened, ben);
    const next = opened;
    await until(() => next.view.find('[data-screen="brand-voice"]') !== null, 'it lands');
    await until(() => next.view.find('[data-ai-permission]') !== null, 'its permission loads');
    await walk(next, second, theirs.clientId, [own.clientId, sibling]);
  }, 240_000);
});
