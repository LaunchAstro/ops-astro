// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #2581 (owner, register 31): with no folder yet, New document says "Make a folder first" with
// the button that makes one beside it, and sends nothing (no raw NOT_FOUND code). A refresh of
// the tree never swaps an open New document for that message.
//
// #3870: nor does a refresh empty an open form's folder list. The tree's last answer fills it
// until the new one lands; a refusal, or another person or business, leaves none of it.

import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { open, json, settle } from './mp-2-1-support.tsx';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { DocsScreen } from '../../apps/web/src/screens/Docs.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { tabRollupFloor } from '../../apps/web/src/data/rollup-floor.ts';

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
  expect(page.view.find('form[aria-label="New folder"]')).not.toBeNull();
  await page.view.type('input[data-docs-field="name"]', 'Handbook');
  await page.view.click('[data-docs-act="send"]');
  await settle();
  expect(named(sent, 'docs.create_folder')[0]?.body).toMatchObject({ name: 'Handbook' });
});

it.each([
  ['new-folder', EMPTY],
  ['new-page', TREE],
] as const)('cancelling %s sends no create command', async (action, tree) => {
  const sent: Sent[] = [];
  const { view } = await open('/docs/', { fetch: docsFetch(sent, tree) });
  await settle();
  await view.click(`[data-docs-act="${action}"]`);
  await view.type('input[data-docs-field]', 'Discard me');
  await view.click('[data-docs-act="cancel"]');
  expect(view.find('input[data-docs-field]')).toBeNull();
  expect(sent.some(({ name }) => name.startsWith('docs.create_'))).toBe(false);
});

it('with a folder, New document still offers the folder choice', async () => {
  const sent: Sent[] = [];
  const page = await open('/docs/', { fetch: docsFetch(sent, TREE) });
  await settle();
  await page.view.click('[data-docs-act="new-page"]');
  expect(page.view.find('select[data-docs-field="folder"]')).not.toBeNull();
  expect(page.view.text()).not.toContain('Make a folder first');
});

it('a refresh of the tree while New document is open keeps what was typed', async () => {
  let hold: Promise<void> | null = null;
  const plain = docsFetch([], TREE);
  const fetch = async (input: unknown, init?: RequestInit) => {
    const path = String(input instanceof Request ? input.url : input);
    if (hold !== null && path.endsWith('/docs/tree')) await hold;
    return plain(input, init);
  };
  const page = await open('/docs/', { fetch: fetch as typeof globalThis.fetch });
  await settle();
  await page.view.click('[data-docs-act="new-page"]');
  await page.view.type('input[data-docs-field="title"]', 'Unsaved document title');
  let release: (() => void) | undefined;
  hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  window.dispatchEvent(new Event('online'));
  await settle();
  expect(page.view.text()).not.toContain('Make a folder first');
  expect((page.view.find('input[data-docs-field="title"]') as HTMLInputElement | null)?.value).toBe(
    'Unsaved document title',
  );
  hold = null;
  release?.();
  await settle();
  expect((page.view.find('input[data-docs-field="title"]') as HTMLInputElement | null)?.value).toBe(
    'Unsaved document title',
  );
});

const TWO_FOLDERS = {
  ok: true,
  folders: [
    { id: 'f-top', name: 'Handbook', parentId: null },
    { id: 'f-other', name: 'Policies', parentId: null },
  ],
  pages: [{ id: 'p-one', folderId: 'f-top', title: 'First week', version: 2 }],
};

/** A fetch whose next `docs.tree` waits, once `hold` is called, for the answer `answer` gives it. */
function heldTree(sent: Sent[]) {
  const plain = docsFetch(sent, TWO_FOLDERS);
  let waiting: Promise<Response> | null = null;
  let give: ((response: Response) => void) | undefined;
  const fetch = async (input: unknown, init?: RequestInit) => {
    const path = String(input instanceof Request ? input.url : input);
    if (waiting !== null && path.endsWith('/docs/tree')) return (await waiting).clone();
    return plain(input, init);
  };
  return {
    fetch: fetch as typeof globalThis.fetch,
    hold: () => {
      waiting = new Promise((resolve) => {
        give = resolve;
      });
    },
    answer: async (response: Response) => {
      give?.(response);
      await settle();
    },
  };
}

/** Read the tree again, as the tab does on coming back online. */
async function reread(): Promise<void> {
  act(() => {
    window.dispatchEvent(new Event('online'));
  });
  await settle();
}

const folderSelect = (view: Mounted) =>
  view.find('select[data-docs-field="folder"]') as HTMLSelectElement | null;
const offered = (view: Mounted) =>
  [...(folderSelect(view)?.options ?? [])].map((option) => option.textContent);

it.each([
  ['New document', '[data-docs-act="new-page"]', ['Handbook', 'Policies']],
  ['Move document', '[data-docs-act="move-page"]', ['Handbook', 'Policies']],
  [
    'Move folder',
    '[data-docs-act="move-folder"][data-folder-id="f-top"]',
    ['Top level', 'Policies'],
  ],
] as const)('an open %s keeps its folders and its choice through a reread', async (...row) => {
  const [, button, folders] = row;
  const tree = heldTree([]);
  const { view } = await open('/docs/', { fetch: tree.fetch });
  await settle();
  await view.click('[data-page-id="p-one"]');
  await settle();
  await view.click(button);
  await view.choose('select[data-docs-field="folder"]', 'f-other');
  tree.hold();
  await reread();
  expect(offered(view)).toEqual(folders);
  expect(folderSelect(view)?.value).toBe('f-other');
  await tree.answer(json(TWO_FOLDERS));
  expect(offered(view)).toEqual(folders);
  expect(folderSelect(view)?.value).toBe('f-other');
});

it('New document opened during a reread starts with a folder and is sent', async () => {
  const sent: Sent[] = [];
  const tree = heldTree(sent);
  const { view } = await open('/docs/', { fetch: tree.fetch });
  await settle();
  tree.hold();
  await reread();
  await view.click('[data-docs-act="new-page"]');
  expect(folderSelect(view)?.value).toBe('f-top');
  await view.type('input[data-docs-field="title"]', 'Leave');
  await view.click('[data-docs-act="send"]');
  await settle();
  expect(named(sent, 'docs.create_page')[0]?.body).toMatchObject({
    folderId: 'f-top',
    title: 'Leave',
  });
});

it('a refused reread leaves an open form none of the old folders, the next read included', async () => {
  const tree = heldTree([]);
  const { view } = await open('/docs/', { fetch: tree.fetch });
  await settle();
  await view.click('[data-docs-act="new-page"]');
  tree.hold();
  await reread();
  await tree.answer(
    json({ refused: true, code: 'PERMISSION_DENIED', names: ['docs:read'], fixes: [] }, 403),
  );
  expect(folderSelect(view)).not.toBeNull();
  expect(offered(view)).toEqual([]);
  tree.hold();
  await reread();
  expect(offered(view)).toEqual([]);
  expect(view.text()).not.toContain('Policies');
});

it.each([
  ['person', 'alpha', 'alpha:noah'],
  ['business', 'bravo', 'bravo:mia'],
] as const)('after a change of %s, none of the old folders shows', async (...row) => {
  const [, businessKey, grantKey] = row;
  const tree = heldTree([]);
  const screen = (business: string, grant: string) => (
    <DocsScreen
      client={
        new OperationsClient({
          origin: '',
          businessKey: business,
          signedIn: true,
          fetch: tree.fetch,
        })
      }
      grantKey={grant}
      rollup={tabRollupFloor()}
    />
  );
  const view = await mount(screen('alpha', 'alpha:mia'));
  await settle();
  await view.click('[data-docs-act="new-page"]');
  expect(offered(view)).toEqual(['Handbook', 'Policies']);
  tree.hold();
  await view.render(screen(businessKey, grantKey));
  await settle();
  expect(offered(view)).toEqual([]);
  expect(view.text()).not.toContain('Handbook');
  expect(view.text()).not.toContain('Policies');
});
