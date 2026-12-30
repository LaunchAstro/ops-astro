// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// MP-2-1 isolation, at the address layer: two businesses, two clients, one
// grant each (Alpha's person on acme-dental, Bravo's on zenith-plumbing, both
// made up). The separations proved here:
//
// - business to business: a client address belonging to the other business
//   draws the shared refusal and names neither that client nor that business;
// - client to client: within the workspace and the portal, an address for a
//   client the person holds no grant on draws the same refusal, and a portal
//   address serves only its own client.
// - MP-11-1 portal isolation: a client's login, signed in, walks every portal
//   address the manifest and the registry answer, for its own client, a
//   client of the same business and the other login's client: only its own
//   onboarding pages open, and every other address draws the refusal and
//   sends no read.
//
// The product has no client records yet (they arrive with MP-10-1), so the
// grant answer here is the `ClientAccess` seam the application is handed, and
// the default the entry supplies holds no client at all. The business half,
// against the real API and Postgres, is `mp-2-1-isolation-api.test.ts`.

// Sequential on purpose: each case is one fresh load, one mounted app at a time.
// oxlint-disable no-await-in-loop

import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { NO_CLIENT_GRANTS, PAGES } from '../../apps/web/src/manifest.ts';
import { ROUTES, matchRoute } from '../../apps/web/src/routes.ts';
import { filled, open, settle } from './mp-2-1-support.tsx';
import type { Mounted } from '../surfaces/mount.tsx';

const scoped = PAGES.filter((page) => page.path.includes(':client'));

const refusalOf = (view: Mounted): string =>
  view.find('[data-outcome="denied"]')?.textContent ?? 'missing';

const PEOPLE = [
  { business: 'alpha', own: 'acme-dental', other: 'zenith-plumbing', otherBusiness: 'bravo' },
  { business: 'bravo', own: 'zenith-plumbing', other: 'acme-dental', otherBusiness: 'alpha' },
] as const;

describe('MP-2-1 isolation', () => {
  theOtherClientIsRefused();
  portalAndDefaultGrants();
});

describe('MP-11-1 portal isolation', () => {
  clientLoginsWalkThePortal();
});

function theOtherClientIsRefused(): void {
  it.each(PEOPLE)(
    '$business opens its own client and is refused the other, naming nothing',
    async ({ business, own, other, otherBusiness }) => {
      expect(scoped.length).toBeGreaterThan(40);
      for (const page of scoped) {
        const mine = await open(filled(page.path, own), { businessKey: business });
        // Its own client's page draws: the screen where one is built, its placeholder elsewhere.
        if (matchRoute(filled(page.path, own)) === null) {
          expect(mine.view.find('[data-outcome="placeholder"]'), page.path).not.toBeNull();
        }
        expect(mine.view.find('[data-outcome="denied"]'), page.path).toBeNull();
        await mine.view.unmount();

        const theirs = await open(filled(page.path, other), { businessKey: business });
        const refusal = theirs.view.find('[data-outcome="denied"]');
        expect(refusal, page.path).not.toBeNull();
        expect(theirs.view.find('[data-outcome="placeholder"]'), page.path).toBeNull();
        expect(refusal?.textContent, page.path).not.toContain(other);
        expect(refusal?.textContent, page.path).not.toContain(otherBusiness);
        // No rail, tab or title for another client's pages either.
        expect(
          theirs.view.all('a[href]').some((a) => a.getAttribute('href')?.includes(other)),
        ).toBe(false);
        await theirs.view.unmount();
      }
    },
  );

  it('refuses an unknown client exactly as it refuses a real one held by nobody here', async () => {
    const unknown = await open('/portal/no-such-client/', { businessKey: 'alpha' });
    const real = await open('/portal/zenith-plumbing/', { businessKey: 'alpha' });
    expect(refusalOf(unknown.view)).toBe(refusalOf(real.view));
    await unknown.view.unmount();
    await real.view.unmount();
  });
}

function portalAndDefaultGrants(): void {
  it('serves a portal address only to its own client', async () => {
    const { view } = await open('/portal/acme-dental/account/connections/', {
      businessKey: 'alpha',
    });
    const links = view.all('a[href]').map((a) => a.getAttribute('href') ?? '');
    expect(links.filter((href) => href.startsWith('/portal/')).length).toBeGreaterThan(5);
    for (const href of links) {
      if (href.startsWith('/portal/')) expect(href).toMatch(/^\/portal\/acme-dental\//u);
    }
    await view.unmount();
  });

  it('holds no client by default, so every client address refuses until grants are wired', async () => {
    for (const page of scoped) {
      const { view } = await open(filled(page.path), { clientAccess: NO_CLIENT_GRANTS });
      expect(view.find('[data-outcome="denied"]'), page.path).not.toBeNull();
      await view.unmount();
    }
  });
}

/** Two clients' logins of two businesses, and a client of the first login's business. */
const ACME = '0b6c1f4e-2d0a-4c51-9a55-6f1b1d0e7a01';
const ZENITH = '5e2d9a7c-8b31-4f0e-b6a2-3c4d5e6f7a02';
const SAME_BUSINESS = '9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b03';
const LOGINS = [
  { business: 'alpha', own: ACME, name: 'Acme Dental', others: [SAME_BUSINESS, ZENITH] },
  { business: 'bravo', own: ZENITH, name: 'Zenith Plumbing', others: [ACME] },
] as const;

/** Every portal address the application answers: the manifest's and the registry's. */
const portalPaths = (): readonly string[] => [
  ...new Set([
    ...PAGES.filter((page) => page.namespace === 'portal').map((page) => page.path),
    ...Object.values(ROUTES)
      .filter((route) => route.namespace === 'portal')
      .map((route) => route.path),
  ]),
];

/** A tab signed in as the client's login, every call it makes noted and never answered. */
async function asClientLogin(address: string, login: (typeof LOGINS)[number]) {
  const sent: string[] = [];
  const kept = {
    businessKey: login.business,
    email: `cal@${login.business}.local`,
    portal: { client: { id: login.own, name: login.name } },
  };
  const opened = await open(address, {
    businessKey: null,
    seed: { 'ops-astro.session': JSON.stringify(kept) },
    fetch: (input) => {
      sent.push(String(input));
      return new Promise<Response>(() => {});
    },
  });
  await act(vi.dynamicImportSettled);
  await settle();
  return { ...opened, sent };
}

function clientLoginsWalkThePortal(): void {
  it.each(LOGINS)(
    'the $business client login opens only its own onboarding pages across every portal address',
    async (login) => {
      const paths = portalPaths();
      expect(paths.length).toBeGreaterThan(20);
      expect(paths).toContain(ROUTES['portal:brand-voice'].path);
      for (const path of paths) {
        for (const client of [login.own, ...login.others]) {
          const address = filled(path, client);
          const { view, sent } = await asClientLogin(address, login);
          const opens =
            client === login.own &&
            [
              'portal:brand-voice',
              'portal:brand-voice-references',
              'portal:website',
              'portal:brand-voice-roadmap',
              'portal:voice-pack',
            ].some((id) => ROUTES[id as keyof typeof ROUTES].path === path);
          if (opens) {
            expect(view.find('[data-outcome="denied"]'), address).toBeNull();
            const allowedUrls = new Set([
              `/api/b/${login.business}/questionnaire/get`,
              `/api/b/${login.business}/session/capabilities`,
              `/api/b/${login.business}/reference/list`,
              `/api/b/${login.business}/voice_pack/get`,
              `/api/b/${login.business}/live?topic=questionnaire%3A${login.own}`,
            ]);
            expect(
              sent.every((url) => allowedUrls.has(url)),
              address,
            ).toBe(true);
            expect(sent.length, address).toBeGreaterThan(0);
          } else {
            expect(view.find('[data-outcome="denied"]'), address).not.toBeNull();
            expect(sent, address).toStrictEqual([]);
            expect(view.find('nav.rail'), address).toBeNull();
          }
          await view.unmount();
        }
      }
    },
  );
}
