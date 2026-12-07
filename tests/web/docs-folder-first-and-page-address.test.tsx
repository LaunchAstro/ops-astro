// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #2581 (owner, register 31): with no folder yet, New document says "Make a folder first" with
// the button that makes one beside it, and sends nothing (no raw NOT_FOUND code). An open page
// has its own address, `/docs/?page=<id>`, so a reload or a pasted link opens that page.

import { afterEach, expect, it, vi } from 'vitest';
import { open, json, settle } from './mp-2-1-support.tsx';
import { docsAt, pageNamedIn } from '../../apps/web/src/screens/docs/docs-address.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

const EMPTY = { ok: true, folders: [], pages: [] };

const TREE = {
  ok: true,
  folders: [{ id: 'f-top', name: 'Handbook', parentId: null }],
  pages: [
    { id: 'p-one', folderId: 'f-top', title: 'First week', version: 2 },
    { id: 'p-two', folderId: 'f-top', title: 'Leave', version: 1 },
  ],
};

const pageOf = (id: string) => ({
  ok: true,
  document: {
    id,
    folderId: 'f-top',
    title: id === 'p-one' ? 'First week' : 'Leave',
    body: id === 'p-one' ? '# Welcome' : '# Leave policy',
    version: 2,
    updatedAt: '2026-11-15T00:00:00.000Z',
  },
});

type Sent = { readonly name: string; readonly body: Record<string, unknown> };

function docsFetch(sent: Sent[], tree: unknown, actions: readonly string[] = ['read', 'write']) {
  const answer = (input: unknown, init?: RequestInit): Response => {
    const path = String(input instanceof Request ? input.url : input);
    const match = /\/([a-z_]+)\/([a-z_]+)$/u.exec(path);
    const name = match === null ? path : `${match[1]}.${match[2]}`;
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    sent.push({ name, body });
    if (name === 'session.capabilities')
      return json({
        ok: true,
        personId: 'person-mia',
        businessKey: 'alpha',
        grants: actions.map((action) => ({ collection: 'docs', action })),
      });
    if (name === 'docs.tree') return json(tree);
    if (name === 'docs.page') return json(pageOf(String(body['pageId'])));
    return json({ ok: true, detail: { folderId: 'f-new', pageId: 'p-new', version: 1 } });
  };
  return (input: unknown, init?: RequestInit) => Promise.resolve(answer(input, init));
}

const named = (sent: readonly Sent[], name: string) => sent.filter((one) => one.name === name);

it('with no folder, New document says "Make a folder first" and sends nothing', async () => {
  const sent: Sent[] = [];
  const page = await open('/docs/', { fetch: docsFetch(sent, EMPTY) });
  await settle();
  await page.view.click('[data-docs-act="new-page"]');
  const form = page.view.find('section[aria-label="New document"]');
  expect(form?.textContent).toContain('Make a folder first');
  expect(page.view.find('select[data-docs-field="folder"]')).toBeNull();
  expect(page.view.find('[data-docs-act="send"]')).toBeNull();
  expect(named(sent, 'docs.create_page')).toHaveLength(0);
  expect(page.view.text()).not.toContain('NOT_FOUND');
});

it('the button beside it opens New folder, and its folder is made', async () => {
  const sent: Sent[] = [];
  const page = await open('/docs/', { fetch: docsFetch(sent, EMPTY) });
  await settle();
  await page.view.click('[data-docs-act="new-page"]');
  await page.view.click('[data-docs-act="folder-first"]');
  expect(page.view.find('section[aria-label="New folder"]')).not.toBeNull();
  await page.view.type('input[data-docs-field="name"]', 'Handbook');
  await page.view.click('[data-docs-act="send"]');
  await settle();
  expect(named(sent, 'docs.create_folder')[0]?.body).toMatchObject({ name: 'Handbook' });
});

it('with a folder, New document still offers the folder choice', async () => {
  const sent: Sent[] = [];
  const page = await open('/docs/', { fetch: docsFetch(sent, TREE) });
  await settle();
  await page.view.click('[data-docs-act="new-page"]');
  expect(page.view.find('select[data-docs-field="folder"]')).not.toBeNull();
  expect(page.view.text()).not.toContain('Make a folder first');
});

it('opening a page gives it its own address', async () => {
  const page = await open('/docs/', { fetch: docsFetch([], TREE) });
  await settle();
  await page.view.click('[data-page-id="p-one"]');
  await settle();
  expect(page.seen.at(-1)).toBe('/docs/?page=p-one');
  expect(page.view.find('article .md__h')?.textContent).toBe('Welcome');
});

it('a reload or a pasted link at that address opens that page', async () => {
  const sent: Sent[] = [];
  const page = await open('/docs/?page=p-two', { fetch: docsFetch(sent, TREE) });
  await settle();
  expect(named(sent, 'docs.page')[0]?.body).toMatchObject({ pageId: 'p-two' });
  expect(page.view.find('article .md__h')?.textContent).toBe('Leave policy');
  expect(page.view.find('[data-page-id="p-two"]')?.getAttribute('aria-current')).toBe('page');
  expect(page.view.text()).not.toContain('Choose a page.');
});

it('the page address round-trips any id, and an address without one names no page', () => {
  expect(pageNamedIn(docsAt('a b&c'))).toBe('a b&c');
  expect(pageNamedIn('/docs/')).toBeNull();
  expect(pageNamedIn('/docs/?page=')).toBeNull();
  expect(pageNamedIn('')).toBeNull();
});
