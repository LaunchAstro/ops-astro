// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: the privacy link is on the sign-in page at every step and opens the installation's document; old business legal links open that business's document (#2719, #1999 proof 30)
//
// #1999 proof 30 (#2719): the privacy policy link is on the page at every
// step and opens the installation's document: the operating business's
// published words, from the business-free address, with no fallback to any
// other business. An old business legal link, whole-pinned or not, opens that
// business's document; a partial or mismatched pin, no pointer, an
// unpublished document and another business's publication read as not
// published. Over the real API: PR 1's sign-in world for the steps, the C81
// legal world for the documents.

import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { matchRoute, type RouteMatch } from '../../apps/web/src/routes.ts';
import { drawOpenScreen } from '../../apps/web/src/screen-registry.tsx';
import type { OpenRouteId } from '../../apps/web/src/routes.ts';
import { serverUrl } from '../acceptance/world.ts';
import { memberIn, useSignInWorld } from '../api/sign-in-world.ts';
import {
  closeLegal,
  digestOf,
  harness,
  openLegal,
  released,
} from '../operations/c81-legal-documents-world.ts';
import { mount, settle } from '../surfaces/mount.tsx';
import { factorMemberIn } from './sign-in-page-people.ts';
import {
  browser,
  openPage,
  person,
  signInAs,
  stepShown,
  until,
  type Page,
} from './sign-in-page-world.tsx';

useSignInWorld('signinpage30');

const POLICY = '/legal/privacy-policy/';
const pages: Page[] = [];
afterEach(async () => {
  // eslint-disable-next-line no-await-in-loop -- one at a time: React's act() calls must not overlap
  for (const page of pages.splice(0)) await page.view.unmount();
});

/** Every link on the page to the privacy policy. */
const policyLinks = (page: Page): readonly string[] =>
  page.view
    .all('a')
    .flatMap((one) =>
      one.textContent === 'Privacy policy' ? [one.getAttribute('href') ?? ''] : [],
    );

describe.skipIf(serverUrl === undefined)('the privacy link at every step', () => {
  it('30. the credentials, granting, checking, code and opening steps each link the installation’s privacy policy', async () => {
    const plain = person();
    await memberIn('alpha', plain.subject);
    const withCode = person();
    await factorMemberIn('bravo', withCode);
    const seen: Record<string, readonly string[]> = {};

    const using = browser([plain]);
    const page = await openPage(using);
    pages.push(page);
    seen['credentials'] = policyLinks(page);
    const holds = [
      ['granting', using.hold((path) => path.startsWith('/token'), 'answer')],
      ['checking', using.hold((path) => path === '/api/session/business', 'answer')],
      ['opening', using.hold((path) => path === '/api/session', 'answer')],
    ] as const;
    await signInAs(page, plain);
    for (const [step, hold] of holds) {
      await hold.reached; // eslint-disable-line no-await-in-loop -- one step at a time
      await settle(); // eslint-disable-line no-await-in-loop -- as above
      expect(stepShown(page), step).toBe('busy');
      seen[step] = policyLinks(page);
      hold.release();
    }
    await until(() => page.landed.length === 1, 'the person lands');

    const coded = browser([withCode]);
    const codePage = await openPage(coded);
    pages.push(codePage);
    await signInAs(codePage, withCode);
    await until(() => stepShown(codePage) === 'code', 'the code step');
    seen['code'] = policyLinks(codePage);

    expect(seen).toEqual({
      credentials: [POLICY],
      granting: [POLICY],
      checking: [POLICY],
      opening: [POLICY],
      code: [POLICY],
    });
    expect(matchRoute(POLICY)).toMatchObject({ id: 'agency:installation-legal' });
  });
});

const read = async (at: string): Promise<Response> => await harness.world.api.request(at);

/** The page an address draws, read through the legal world's API, once its read has answered. */
async function opened(address: string): Promise<string> {
  const match = matchRoute(address.split('?')[0] ?? '') as RouteMatch<OpenRouteId> | null;
  expect(match?.id).toMatch(/^agency:(installation-)?legal$/u);
  const view = await mount(
    drawOpenScreen(match as RouteMatch<OpenRouteId>, {
      apiOrigin: '',
      fetch: read as typeof fetch,
      path: address,
    }),
  );
  await until(
    () =>
      view.find('[data-paragraph], [data-outcome="not-published"], [data-outcome="failed"]') !==
      null,
    `${address} answers`,
  );
  const text = view.text();
  await view.unmount();
  return text;
}

// eslint-disable-next-line max-lines-per-function -- the cases share this file's world and helpers
describe.skipIf(serverUrl === undefined)('the documents the links open', () => {
  beforeAll(async () => {
    if (serverUrl === undefined) return;
    await openLegal('signinpage30legal');
  }, 120_000);
  afterAll(async () => {
    await closeLegal();
  });

  it('30. the installation’s link opens the operating business’s policy, and an old business link opens that business’s', async () => {
    const { world } = harness;
    const ours = await released({
      document: 'privacy-policy',
      body: `alpha policy ${randomUUID()}`,
    });
    const theirs = await released(
      { document: 'privacy-policy', body: `bravo policy ${randomUUID()}` },
      world.bea.token,
      'bravo',
    );
    const installation = await opened(POLICY);
    expect(installation).toContain(String(ours.body.body));
    expect(installation).not.toContain(String(theirs.body.body));
    expect(await opened('/legal/bravo/privacy-policy/')).toContain(String(theirs.body.body));
    const pin = `?version=${String(ours.body.version)}&digest=${digestOf(String(ours.body.body))}`;
    expect(await opened(`/legal/alpha/privacy-policy/${pin}`)).toContain(String(ours.body.body));
  });

  it('30. a partial or mismatched pin, no pointer, an unpublished document and another business’s publication read as not published', async () => {
    const { world } = harness;
    const ours = await released({
      document: 'privacy-policy',
      body: `alpha policy ${randomUUID()}`,
    });
    await released(
      { document: 'data-handling', body: `bravo only ${randomUUID()}` },
      world.bea.token,
      'bravo',
    );
    const NOT_PUBLISHED = 'This document is not published.';
    expect(
      await opened(`/legal/alpha/privacy-policy/?version=${String(ours.body.version)}`),
    ).toContain(NOT_PUBLISHED);
    expect(
      await opened(
        `/legal/alpha/privacy-policy/?version=${String(ours.body.version)}&digest=${'0'.repeat(64)}`,
      ),
    ).toContain(NOT_PUBLISHED);
    expect(await opened('/legal/client-terms/')).toContain(NOT_PUBLISHED);
    expect(await opened('/legal/data-handling/')).toContain(NOT_PUBLISHED);
    await world.db.admin.execute('update ops.installation set operator_business_id = null');
    try {
      expect(await opened(POLICY)).toContain(NOT_PUBLISHED);
    } finally {
      await world.db.admin.execute('update ops.installation set operator_business_id = $1', [
        world.alpha,
      ]);
    }
  });
});
