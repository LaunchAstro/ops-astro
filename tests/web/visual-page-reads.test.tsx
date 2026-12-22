// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { matchRoute, pathTo } from '../../apps/web/src/routes.ts';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import { HARBOUR } from '../visual/made-up-access.ts';
import { madeUpAnswer } from '../visual/made-up-api.ts';
import { json, open } from './mp-2-1-support.tsx';

const fetch: typeof globalThis.fetch = (url, init) => {
  const body: unknown = JSON.parse(String(init?.body ?? '{}'));
  const answer = madeUpAnswer(
    String(url),
    {},
    typeof body === 'object' && body !== null ? body : {},
    init?.method ?? 'GET',
  );
  return Promise.resolve(
    answer === undefined || 'pending' in answer ? json({}, 503) : json(answer.json, answer.status),
  );
};

const portal = { client: HARBOUR.clientId };

async function pageAt(address: string, businessKey: string | null = 'alpha', request = fetch) {
  const { view } = await open(address, {
    fetch: request,
    businessKey,
    clientAccess: (business, id) => business === 'alpha' && id === HARBOUR.clientId,
  });
  await act(vi.dynamicImportSettled);
  expect(view.find('.shell .topbar__default-title')).toHaveProperty(
    'textContent',
    matchRoute(address)?.route.title,
  );
  return view;
}

it('shows the saved brand name in the separate brand voice preview', async () => {
  const view = await pageAt(pathTo('portal:brand-voice', portal));
  await view.click('[data-voice-mode="preview"] [data-voice-open] button');
  expect(view.find('[data-question="q_9b3091711feb"] input')).toHaveProperty(
    'value',
    'Harbour Physio',
  );
});

it('shows a ready reference and keeps its notes when the signed download is unavailable', async () => {
  const view = await pageAt(pathTo('portal:brand-voice-references', portal));
  const files = view.find('[data-reference-list]');
  expect(files?.textContent).toContain('Writing examples.pdf');
  expect(files?.textContent).toContain('Direct language and a welcoming tone.');
  await view.click('[data-reference-download] button');
  expect(view.find('[data-reference-list]')?.textContent).toContain(
    'The file could not be updated.',
  );
  expect(view.find('[data-reference-list]')?.textContent).toContain(
    'Direct language and a welcoming tone.',
  );
});

it('lists the current and other sessions and lets the reader cancel signing out', async () => {
  const signOuts: string[] = [];
  const view = await pageAt(pathTo('agency:settings'), 'alpha', (url, init) => {
    const path = String(url);
    if (path.endsWith('/sessions/end-others')) signOuts.push(path);
    return fetch(url, init);
  });
  const list = view.find('[data-sessions="list"]');
  expect(list?.textContent).toContain('This session');
  expect(list?.textContent).toContain('Another session');
  await view.click('[data-sessions="end-others"] button');
  await view.click('[data-confirm="end-others"] [data-act="keep"] button');
  expect(view.find('[data-confirm="end-others"]')).toBeNull();
  expect(view.all('[data-sessions="list"] tbody tr')).toHaveLength(2);
  expect(signOuts).toEqual([]);
});

it.each([
  ['/legal/', 'this installation', null],
  ['/legal/alpha/', 'Alpha', null],
  ['/legal/', 'this installation', 'alpha'],
  ['/legal/alpha/', 'Alpha', 'alpha'],
] as const)(
  'reads %s documents for %s with session business %s',
  async (prefix, owner, businessKey) => {
    const view = await pageAt(`${prefix}privacy-policy/`, businessKey);
    expect(view.find('[data-paragraph]')?.textContent).toBe(`Sample privacy policy for ${owner}.`);
    expect(view.text()).toContain('Version 1.0, published 2026-09-20');
    await view.click(`a[href="${prefix}client-terms/"]`);
    expect(view.find('[data-paragraph]')?.textContent).toBe(`Sample client terms for ${owner}.`);
  },
);

it('opens all eleven sections of the website preview with the general visual answers', async () => {
  const view = await pageAt(pathTo('portal:website', portal));
  expect(view.all('[data-website-mode="preview"] [data-website-section]')).toHaveLength(11);
  for (const { id, title } of WEBSITE_V1.sections) {
    // oxlint-disable-next-line no-await-in-loop -- each section opens from the overview
    await view.click(`[data-website-section="${id}"] button`);
    expect(view.find(`[data-website-open-section="${id}"]`)?.textContent).toContain(title);
    if (id === 'assets')
      expect(view.find('[data-website-file="w-link-logo"] a')?.textContent).toBe(
        'https://harbour.sharepoint.com/website/logo',
      );
    // oxlint-disable-next-line no-await-in-loop -- return before opening the next section
    await view.click('[data-website-back] button');
  }
});
