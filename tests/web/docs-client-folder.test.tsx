// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's own Docs folder on the Docs screen: the tree draws each client's folder under
// Clients, after the business's folders, by the client's name, with no Rename or Move. At
// /docs/?client=<id> the screen marks that client's folder, or, when it has none yet, makes it
// once with docs.create_folder naming the client and reads the tree again. A session that may only
// read Docs is told the folder is not made yet, and sends nothing. Every name is made up.

import { afterEach, expect, it, vi } from 'vitest';
import { open, json, settle } from './mp-2-1-support.tsx';

afterEach(() => {
  vi.restoreAllMocks();
});

const clientDocsAt = (clientId: string): string => `/docs/?client=${clientId}`;
const NO_CLIENT_FOLDER_YET =
  'This client has no Docs folder yet. Someone who may write Docs makes it by opening this page.';

const HARBOUR = '0b8f6a52-2a4f-4f39-9d0e-0a7c1d2e3f40';
const RIDGE = '1c9a7b63-3b5a-4a4a-8e1f-1b8d2e3f4a51';

const BUSINESS = { id: 'f-handbook', name: 'Handbook', parentId: null };
const HARBOUR_FOLDER = {
  id: 'f-harbour',
  name: 'Harbour Dental',
  parentId: null,
  clientId: HARBOUR,
};

const TREE = {
  ok: true,
  folders: [BUSINESS, HARBOUR_FOLDER, { id: 'f-reports', name: 'Reports', parentId: 'f-harbour' }],
  pages: [{ id: 'p-voice', folderId: 'f-harbour', title: 'Brand voice', version: 1 }],
};

type Sent = { readonly name: string; readonly body: Record<string, unknown> };

/** The Docs reads and writes; `trees` answers each tree read in turn, the last one repeated. */
function docsFetch(sent: Sent[], trees: readonly unknown[], actions = ['read', 'write']) {
  let reads = 0;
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
    if (name === 'docs.tree') {
      const tree = trees[Math.min(reads, trees.length - 1)];
      reads += 1;
      return json(tree);
    }
    return json({ ok: true, detail: { folderId: 'f-ridge', created: true } });
  };
  return (input: unknown, init?: RequestInit) => Promise.resolve(answer(input, init));
}

const named = (sent: readonly Sent[], name: string) => sent.filter((one) => one.name === name);

it("the tree draws each client's folder under Clients by the client's name, after the business's, with no Rename or Move", async () => {
  const page = await open('/docs/', { fetch: docsFetch([], [TREE]) });
  await settle();
  const group = page.view.find('[data-docs-group="clients"]');
  expect(group?.textContent).toContain('Harbour Dental');
  expect(group?.textContent).toContain('Brand voice');
  expect(group?.textContent).toContain('Reports');
  expect(group?.textContent).not.toContain('Handbook');
  const tree = page.view.find('nav[aria-label="Folders"]')?.textContent ?? '';
  expect(tree.indexOf('Handbook')).toBeLessThan(tree.indexOf('Clients'));
  expect(page.view.find('[data-folder-id="f-harbour"][data-docs-act]')).toBeNull();
  expect(
    page.view.find('button[data-docs-act="rename-folder"][data-folder-id="f-harbour"]'),
  ).toBeNull();
  expect(
    page.view.find('button[data-docs-act="rename-folder"][data-folder-id="f-reports"]'),
  ).not.toBeNull();
  expect(
    page.view.find('button[data-docs-act="rename-folder"][data-folder-id="f-handbook"]'),
  ).not.toBeNull();
});

it('with no client folder yet, the tree draws no Clients group', async () => {
  const page = await open('/docs/', {
    fetch: docsFetch([], [{ ok: true, folders: [BUSINESS], pages: [] }]),
  });
  await settle();
  expect(page.view.find('[data-docs-group="clients"]')).toBeNull();
  expect(page.view.text()).toContain('Handbook');
});

it('at a client with a folder, the screen marks it and makes nothing', async () => {
  const sent: Sent[] = [];
  const page = await open(clientDocsAt(HARBOUR), { fetch: docsFetch(sent, [TREE]) });
  await settle();
  expect(
    (page.view.find('[aria-current="location"]') as HTMLElement | null)?.dataset['clientId'],
  ).toBe(HARBOUR);
  expect(named(sent, 'docs.create_folder')).toHaveLength(0);
});

it('at a client with no folder yet, the screen makes it once, naming the client, and reads the tree again', async () => {
  const sent: Sent[] = [];
  const after = {
    ...TREE,
    folders: [
      ...TREE.folders,
      { id: 'f-ridge', name: 'Ridge Bakery', parentId: null, clientId: RIDGE },
    ],
  };
  const page = await open(clientDocsAt(RIDGE), { fetch: docsFetch(sent, [TREE, after]) });
  await settle();
  await settle();
  const opens = named(sent, 'docs.create_folder');
  expect(opens).toHaveLength(1);
  expect(opens[0]?.body).toMatchObject({ clientId: RIDGE });
  expect(opens[0]?.body).not.toHaveProperty('name');
  expect(opens[0]?.body).not.toHaveProperty('parentId');
  expect(named(sent, 'docs.tree').length).toBeGreaterThanOrEqual(2);
  expect(
    (page.view.find('[aria-current="location"]') as HTMLElement | null)?.dataset['clientId'],
  ).toBe(RIDGE);
  expect(page.view.find('[data-docs-note="client-folder"]')).toBeNull();
});

it('a session that may only read Docs is told the folder is not made yet, and sends nothing', async () => {
  const sent: Sent[] = [];
  const page = await open(clientDocsAt(RIDGE), { fetch: docsFetch(sent, [TREE], ['read']) });
  await settle();
  expect(page.view.find('[data-docs-note="client-folder"]')?.textContent).toBe(
    NO_CLIENT_FOLDER_YET,
  );
  expect(named(sent, 'docs.create_folder')).toHaveLength(0);
});
