// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Two mounted Docs views read one synthetic API's page. The test supplies each
// commit hint through the fake socket, independently of the writer's response.
import { act } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { FLOOR_MS } from '../../apps/web/src/data/live.ts';
import { PACE_MS } from '../../apps/web/src/data/live-signals.ts';
import { createRollupFloor } from '../../apps/web/src/data/rollup-floor.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { DocsScreen } from '../../apps/web/src/screens/Docs.tsx';
import type { DocsPageResult } from '../../packages/core-wire/src/index.ts';
import { deferredSave, editorOf } from '../rich-text/editor-control.tsx';
import { hostedLive } from '../support/hosted-live.ts';
import { realtimeOn } from '../support/hosted-stand-in.ts';
import { docsText, typeDocs } from '../web/docs-editor.tsx';
import { mount, type Mounted } from './mount.tsx';

const businessId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const channel = `live:${businessId}:docs`;
const folders = [
  { id: 'f', name: 'Planning', parentId: null },
  { id: 'g', name: 'Meetings', parentId: null },
];
const other = { id: 'q', title: 'Budget', folderId: 'f', version: 7 };
const opening = {
  id: 'p',
  title: 'Agenda',
  body: 'Opening words',
  folderId: 'f',
  version: 1,
  updatedAt: '2026-12-01T00:00:00Z',
};
type Store = { page: DocsPageResult['document'] };
const save = '[data-docs-act="save"]';
const draft = 'Keep my notes';
const refresh = ['/api/b/alpha/docs/page', '/api/b/alpha/docs/tree'];

function update(store: Store, request: Record<string, unknown>) {
  const page = store.page;
  if (request['pageId'] !== page.id) throw new Error('Unexpected page');
  if (request['expectedVersion'] !== page.version) {
    return Response.json(
      { refused: true, code: 'VERSION_STALE', names: ['expectedVersion'], fixes: [] },
      { status: 409 },
    );
  }
  const { body, folderId } = request;
  const version = page.version + 1;
  store.page = {
    ...page,
    version,
    body: typeof body === 'string' ? body : page.body,
    folderId: typeof folderId === 'string' ? folderId : page.folderId,
  };
  return Response.json({ ok: true, detail: { pageId: page.id, version } });
}

function docsApi(store: Store, personId: string) {
  const reads: string[] = [];
  const writes: Record<string, unknown>[] = [];
  const delay = { reply: Promise.resolve() };
  const hosted = hostedLive({
    businessId,
    businessKey: 'alpha',
    personId,
    async rest(url, init) {
      const request = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (url === '/api/b/alpha/docs/update_page') {
        writes.push(request);
        return update(store, request);
      }
      reads.push(url);
      if (url === '/api/b/alpha/session/capabilities') {
        const grants = ['read', 'write'].map((action) => ({ collection: 'docs', action }));
        return Response.json({ ok: true, businessKey: 'alpha', personId, grants });
      }
      const page = store.page;
      await delay.reply;
      if (url === '/api/b/alpha/docs/tree') {
        const { id, title, folderId, version } = page;
        const pages = [{ id, title, folderId, version }, other];
        return Response.json({ ok: true, folders, pages });
      }
      if (url === '/api/b/alpha/docs/page' && request['pageId'] === page.id) {
        return Response.json({ ok: true, document: page });
      }
      throw new Error(`Unexpected read ${url}`);
    },
  });
  return { fetch: hosted.fetch, reads, writes, delay };
}

async function reader(store: Store, personId: string, inPanel: boolean) {
  const { fetch, reads, writes, delay } = docsApi(store, personId);
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  const view = await mount(
    <DocsScreen
      client={client}
      grantKey={`alpha:${personId}`}
      rollup={createRollupFloor()}
      inPanel={inPanel}
      address={inPanel ? '/docs/' : '/docs/?page=p'}
      navigate={vi.fn()}
    />,
  );
  if (inPanel) await view.click('[data-page-id="p"]');
  return { view, reads, writes, delay };
}

async function advancePastPacing() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PACE_MS + 1);
  });
}

async function edit(view: Mounted, words: string) {
  await view.click('[data-docs-act="edit"]');
  await act(async () => {
    await import('../../packages/ui/src/rich-text/RichTextEditor.tsx');
  });
  await typeDocs(view, words);
}

function expectPage(view: Mounted, folder: string, words: string) {
  const branch = (id: string) => view.find(`span[data-folder-id="${id}"]`)?.closest('li');
  const current = branch(folder)?.querySelector('[data-page-id="p"][aria-current="page"]');
  expect(docsText(view)).toBeNull();
  expect(current?.textContent).toBe('Agenda');
  expect(branch('f')?.querySelector('[data-page-id="q"]')?.textContent).toBe('Budget');
  expect(view.find('article')?.querySelector('.rich-text-view')?.textContent).toBe(words);
}

async function checkDraft(
  writer: Mounted,
  second: Awaited<ReturnType<typeof reader>>,
  hint: (commitId: string) => Promise<void>,
) {
  const { view, reads, writes, delay } = second;
  const before = reads.length;
  await edit(view, draft);
  await edit(writer, 'Revised agenda');
  await writer.click(save);
  expectPage(writer, 'g', 'Revised agenda');
  expect(reads).toHaveLength(before);

  const editor = view.host.querySelector<HTMLElement>('[contenteditable]');
  await act(() => {
    editor?.focus();
    editorOf(view).commands.setTextSelection({ from: 1, to: 5 });
  });
  const expectSelection = () => {
    expect(view.find('[contenteditable]')).toBe(editor);
    expect(docsText(view)).toBe(draft);
    expect(document.activeElement).toBe(editor);
    expect(document.getSelection()?.toString()).toBe('Keep');
  };
  expectSelection();
  const held = deferredSave();
  delay.reply = held.promise;
  await hint('second-save');
  expect(view.all('[aria-busy="true"][data-outcome="loading"]')).toHaveLength(2);
  expectSelection();
  await act(async () => {
    held.resolve();
    await held.promise;
  });
  expect(reads.slice(before).toSorted()).toEqual(refresh);
  expectSelection();

  await view.click(save);
  expect(writes).toMatchObject([{ pageId: 'p', expectedVersion: 3, body: draft }]);
  expect(view.find('[data-docs-refusal]')?.textContent).toContain('This page changed');
  expectSelection();
  await view.click('[data-docs-act="cancel"]');
  expectPage(view, 'g', 'Revised agenda');
  expect(reads.slice(before).toSorted()).toEqual(refresh);
}

it('a second Docs reader refreshes on distinct hints and cannot save over a newer page', async () => {
  const { fake, stop } = realtimeOn();
  onTestFinished(stop);
  const start = Date.now();
  const store = { page: opening };
  const { view: panel } = await reader(store, 'writer', true);
  const second = await reader(store, 'reader', false);
  const { view, reads } = second;
  const hint = async (commitId: string) => {
    fake.broadcast(channel, 'changed', commitId);
    await advancePastPacing();
  };
  await advancePastPacing();
  expect(fake.held()).toEqual([channel, channel]);
  expectPage(view, 'f', 'Opening words');

  // Move and Save are separate writes. Deliver only the hint for the save.
  const before = reads.length;
  await panel.click('[data-docs-act="move-page"]');
  await panel.choose('[data-docs-field="folder"]', 'g');
  await panel.click('[data-docs-act="send"]');
  await edit(panel, 'First agenda');
  await panel.click(save);
  await advancePastPacing();
  expectPage(panel, 'g', 'First agenda');
  expect(reads).toHaveLength(before);
  expectPage(view, 'f', 'Opening words');
  await hint('first-save');
  expect(reads.slice(before).toSorted()).toEqual(refresh);
  expectPage(view, 'g', 'First agenda');

  await checkDraft(panel, second, hint);
  expect(store.page).toMatchObject({ version: 4, body: 'Revised agenda' });

  // An old hint must not fetch the third save, even outside the pacing window.
  const after = reads.length;
  await edit(panel, 'Final agenda');
  await panel.click(save);
  expectPage(panel, 'g', 'Final agenda');
  await hint('first-save');
  expect(reads).toHaveLength(after);
  expectPage(view, 'g', 'Revised agenda');
  await hint('third-save');
  expect(reads.slice(after).toSorted()).toEqual(refresh);
  expectPage(view, 'g', 'Final agenda');
  expect(Date.now() - start).toBeLessThan(FLOOR_MS);
});
