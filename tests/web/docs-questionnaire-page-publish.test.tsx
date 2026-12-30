// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's voice pack page on the Docs screen (#4234): the screen says how an edit reaches the
// client, shows what changed before the button, and publishes the version and pack it showed. A
// reader who may not publish is offered nothing, and any other page says nothing of it. Made up.

import { afterEach, expect, it, vi } from 'vitest';
import { json, open, settle } from './mp-2-1-support.tsx';

afterEach(() => {
  vi.restoreAllMocks();
});

type Sent = { readonly name: string; readonly body: Record<string, unknown> };

const CHANGE = { part: 'tone', title: 'Tone and personality', before: 'Calm.', after: 'Warm.' };

/** What the server answers whatever was published. */
const ANSWERS: Readonly<Record<string, unknown>> = {
  'session.capabilities': {
    ok: true,
    personId: 'person-mia',
    businessKey: 'alpha',
    grants: ['read', 'write'].map((action) => ({ collection: 'docs', action })),
  },
  'docs.tree': {
    ok: true,
    folders: [{ id: 'f-one', name: 'Harbour Physio', parentId: null, clientId: 'c-one' }],
    pages: [
      { id: 'p-pack', folderId: 'f-one', title: 'Pack', version: 2, clientId: 'c-one' },
      { id: 'p-plain', folderId: 'f-one', title: 'Plain', version: 2 },
    ],
  },
};

/** The Docs of one client's voice pack page and one plain page; `answers` replace an answer. */
function docs(sent: Sent[], answers: Readonly<Record<string, () => Response>> = {}) {
  let published = false;
  return (input: unknown, init?: RequestInit): Promise<Response> => {
    const path = String(input instanceof Request ? input.url : input);
    const match = /\/([a-z_]+)\/([a-z_]+)$/u.exec(path);
    const name = match === null ? path : `${match[1]}.${match[2]}`;
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    sent.push({ name, body });
    const own = answers[name];
    if (own !== undefined) return Promise.resolve(own());
    const answer = (): unknown => {
      if (ANSWERS[name] !== undefined) return ANSWERS[name];
      if (name === 'docs.page')
        return {
          ok: true,
          document: {
            id: body['pageId'],
            folderId: 'f-one',
            title: 'A page',
            body: 'Text',
            version: 2,
            updatedAt: '2026-12-29T00:00:00.000Z',
          },
        };
      if (name === 'voice_pack.page')
        return {
          ok: true,
          clientId: 'c-one',
          pageId: 'p-pack',
          version: 2,
          packId: published ? 'k-four' : 'k-three',
          round: published ? 4 : 3,
          finished: false,
          changes: published ? [] : [CHANGE],
        };
      published ||= name === 'voice_pack.publish_page';
      return { ok: true, detail: {} };
    };
    return Promise.resolve(json(answer()));
  };
}

async function openPage(sent: Sent[], pageId: string, answers = {}) {
  const page = await open('/docs/', { fetch: docs(sent, answers) });
  await settle();
  await page.view.click(`[data-page-id="${pageId}"]`);
  await settle();
  return page.view;
}

const refusal =
  (code: string, status: number, names: readonly string[] = []) =>
  () =>
    json({ refused: true, code, names, fixes: ['Do this first.'] }, status);

it('shows each changed part before the button, and publishes what it showed', async () => {
  const sent: Sent[] = [];
  const view = await openPage(sent, 'p-pack');
  expect(view.text()).toContain('only once it is published');
  const change = view.find('[data-pack-change="tone"]');
  expect(change?.textContent).toContain('Calm.');
  expect(change?.textContent).toContain('Warm.');
  await view.click('[data-docs-act="publish-pack"]');
  await settle();
  const publishes = sent.filter(({ name }) => name === 'voice_pack.publish_page');
  expect(publishes).toHaveLength(1);
  expect(publishes[0]?.body).toMatchObject({
    pageId: 'p-pack',
    expectedVersion: 2,
    packId: 'k-three',
  });
  expect(view.find('[data-pack-published="3"]')).not.toBeNull();
  expect(view.find('[data-docs-act="publish-pack"]')).toBeNull();
});

it('says the server’s words when the publish is refused, and reads what changed again', async () => {
  const sent: Sent[] = [];
  const view = await openPage(sent, 'p-pack', {
    'voice_pack.publish_page': refusal('VERSION_STALE', 409, ['packId']),
  });
  const reads = () => sent.filter(({ name }) => name === 'voice_pack.page').length;
  const before = reads();
  await view.click('[data-docs-act="publish-pack"]');
  await settle();
  expect(view.find('[role="alert"]')?.textContent).toContain('Do this first.');
  expect(reads()).toBe(before + 1);
  expect(view.find('[data-pack-change="tone"]')).not.toBeNull();
  expect(view.find('[data-pack-published]')).toBeNull();
});

it('offers nothing to a reader who may not publish, and nothing beside an open editor', async () => {
  const view = await openPage([], 'p-pack', {
    'voice_pack.page': refusal('SCOPE_NOT_GRANTED', 403),
  });
  expect(view.find('[data-docs-pack]')).not.toBeNull();
  expect(view.find('[data-docs-act="publish-pack"]')).toBeNull();
  expect(view.text()).not.toContain('SCOPE_NOT_GRANTED');
  await view.click('[data-docs-act="edit"]');
  expect(view.find('[data-docs-pack]')).toBeNull();
});

it('says what is wrong with a page that cannot be published', async () => {
  const view = await openPage([], 'p-pack', {
    'voice_pack.page': refusal('VOICE_PACK_PAGE_SHAPE', 409, ['tone']),
  });
  expect(view.find('[data-pack-problem="VOICE_PACK_PAGE_SHAPE"]')?.textContent).toContain('tone');
  expect(view.find('[data-docs-act="publish-pack"]')).toBeNull();
});

it('says nothing of it on any other page', async () => {
  const sent: Sent[] = [];
  const view = await openPage(sent, 'p-plain');
  expect(view.find('[data-docs-pack]')).toBeNull();
  expect(sent.some(({ name }) => name === 'voice_pack.page')).toBe(false);
});
