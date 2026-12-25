// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { deferredSave, editorOf } from '../rich-text/editor-control.tsx';
import { mount } from './mount.tsx';
import { typeDocs, docsText } from '../web/docs-editor.tsx';
import { DocsScreen } from '../../apps/web/src/screens/Docs.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import * as live from '../../apps/web/src/data/live.ts';
import type { RollupFloor } from '../../apps/web/src/data/rollup-floor.ts';

afterEach(() => vi.restoreAllMocks());

function busOf() {
  const listeners = new Set<(change: live.LiveChange) => void>();
  const topics: string[] = [];
  const follow = vi.fn((topic: string, callback: (change: live.LiveChange) => void) => {
    topics.push(topic);
    listeners.add(callback);
    return () => listeners.delete(callback);
  });
  vi.spyOn(live, 'hubOf').mockReturnValue({
    follow,
    presence: () => () => {},
    watch: () => () => {},
    downSince: null,
  });
  const floors = new Set<() => void>();
  const rollup: RollupFloor = {
    follow: (callback) => {
      floors.add(callback);
      return () => floors.delete(callback);
    },
  };
  return { listeners, topics, rollup, floors };
}

function clientOf() {
  const state = { version: 1, wait: Promise.resolve(), denied: '' };
  const write = vi.fn(() => Promise.resolve(Response.json({ ok: true, detail: { version: 3 } })));
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: write,
  });
  const saves = vi.spyOn(client, 'mutate');
  const reads: string[] = [];
  vi.spyOn(client, 'read').mockImplementation(async (name, body) => {
    reads.push(name);
    const other = body['pageId'] === 'q';
    if (name === state.denied) {
      return { refused: true, code: 'SCOPE_NOT_GRANTED', names: ['docs:read'], fixes: [] };
    }
    const pages = [
      { id: 'p', folderId: 'f', title: `Page ${state.version}`, version: state.version },
      { id: 'q', folderId: 'f', title: 'Other page', version: 7 },
    ];
    const document = {
      ...pages[other ? 1 : 0],
      body: other ? 'Other words' : 'Server words',
      updatedAt: '2026-12-01T00:00:00Z',
    };
    const grants = [{ collection: 'docs', action: 'write' }];
    const folders = [{ id: 'f', name: 'Folder', parentId: null }];
    const value =
      name === 'session.capabilities'
        ? { ok: true, personId: 'p', businessKey: 'alpha', grants }
        : name === 'docs.tree'
          ? { ok: true, folders, pages }
          : { ok: true, document };
    await state.wait;
    return { ok: true, value };
  });
  return { client, state, reads, write, saves };
}

const edit = '[data-docs-act="edit"]';
const save = '[data-docs-act="save"]';
const first = '[data-page-id="p"]';
const second = '[data-page-id="q"]';

async function release(held: ReturnType<typeof deferredSave>) {
  await act(async () => {
    held.resolve();
    await held.promise;
  });
}

async function openDraft(inPanel: boolean) {
  const bus = busOf();
  const api = clientOf();
  function Screen({ reader }: { reader: string }) {
    const [address, navigate] = useState('/docs/');
    return (
      <DocsScreen
        client={api.client}
        grantKey={reader}
        rollup={bus.rollup}
        address={address}
        navigate={navigate}
        inPanel={inPanel}
      />
    );
  }
  const view = await mount(<Screen reader="alpha:p" />);
  await view.click(first);
  await view.click(edit);
  await act(async () => {
    await import('../../packages/ui/src/rich-text/RichTextEditor.tsx');
  });
  await typeDocs(view, 'Opening draft');
  const refresh = async () => {
    await act(async () => {
      for (const listener of bus.listeners) listener('changed');
      await Promise.resolve();
    });
  };
  const startSave = async () => {
    const pending = deferredSave();
    api.write.mockReturnValueOnce(
      pending.promise.then(() => Response.json({ ok: true, detail: { version: 2 } })),
    );
    await view.click(save);
    return () => release(pending);
  };
  return { ...api, bus, view, refresh, startSave, Screen };
}

it('a Docs signal refreshes the tree and chosen page while an unsaved editor stays mounted', async () => {
  const { view, state, reads, refresh, bus } = await openDraft(true);
  const { listeners, topics, floors } = bus;
  expect(topics).toEqual(['docs', 'docs']);
  const editor = view.find('[contenteditable]');
  state.version = 2;
  const before = reads.length;
  await refresh();
  expect(reads.slice(before).toSorted()).toEqual(['docs.page', 'docs.tree']);
  expect(view.text()).toContain('Page 2');
  expect(view.find('[contenteditable]')).toBe(editor);
  expect(docsText(view)).toBe('Opening draft');
  const floorBefore = reads.length;
  await act(async () => {
    for (const callback of floors) callback();
    await Promise.resolve();
  });
  expect(reads.slice(floorBefore).toSorted()).toEqual(['docs.page', 'docs.tree']);
  expect(view.find('[contenteditable]')).toBe(editor);
  await view.unmount();
  expect(listeners.size).toBe(0);
  expect(floors.size).toBe(0);
});

it.each([true, false])(
  'visiting another page keeps unsaved and refused words and their opening version (panel %s)',
  async (panel) => {
    const { view, state, write, saves } = await openDraft(panel);
    state.version = 5;
    await view.click(second);
    expect(view.find('article')?.textContent).toContain('Other words');
    expect(docsText(view)).toBeNull();
    // Exercise the destructive transition if Edit is offered on the second page.
    if (view.host.querySelector(edit)) await view.click(edit);
    await view.click(first);
    expect(saves).not.toHaveBeenCalled();
    expect(docsText(view)).toBe('Opening draft');
    write.mockResolvedValueOnce(
      Response.json(
        { refused: true, code: 'VERSION_STALE', names: ['expectedVersion'], fixes: [] },
        { status: 409 },
      ),
    );
    await view.click(save);
    expect(view.text()).toContain('This page changed since you opened it');
    await view.click(second);
    expect(view.host.querySelector(edit)).toBeNull();
    await view.click('[data-docs-act="return-draft"]');
    expect(docsText(view)).toBe('Opening draft');
    expect(view.text()).toContain('This page changed since you opened it');
    await view.click(save);
    expect(saves.mock.calls.map(([, body]) => body)).toEqual([
      { pageId: 'p', expectedVersion: 1, body: 'Opening draft' },
      { pageId: 'p', expectedVersion: 1, body: 'Opening draft' },
    ]);
    await view.click(second);
    await view.click(edit);
    expect(docsText(view)).toBe('Other words');
  },
);

it.each([true, false])(
  'one pending save survives a held tree and page refresh and a page round trip (panel %s)',
  async (panel) => {
    const { view, state, reads, startSave, saves, refresh } = await openDraft(panel);
    const finish = await startSave();
    await typeDocs(view, 'Intervening words');
    const editor = view.host.querySelector<HTMLElement>('[contenteditable]');
    await act(() => {
      editor?.focus();
      editorOf(view).commands.setTextSelection({ from: 1, to: 6 });
    });
    const held = deferredSave();
    state.wait = held.promise;
    state.version = 8;
    const before = reads.length;
    await refresh();
    expect(reads.slice(before).toSorted()).toEqual(['docs.page', 'docs.tree']);
    expect(view.all('[aria-busy="true"][data-outcome="loading"]')).toHaveLength(2);
    expect(document.activeElement).toBe(editor);
    expect(document.getSelection()?.toString()).toBe('Inter');
    expect(view.host.querySelector(save)).toHaveProperty('disabled', true);
    await release(held);
    expect(view.find('[contenteditable]')).toBe(editor);
    await view.click(second);
    expect(view.find('article')?.textContent).toContain('Other words');
    await view.click(first);
    expect(docsText(view)).toBe('Intervening words');
    await typeDocs(view, 'Later words');
    await view.click(save);
    await act(async () => {
      const keys = { key: 'Enter', ctrlKey: true, bubbles: true };
      view.find('[contenteditable]')?.dispatchEvent(new KeyboardEvent('keydown', keys));
      await Promise.resolve();
    });
    expect(saves).toHaveBeenCalledTimes(1);
    expect(view.host.querySelector(save)).toHaveProperty('disabled', true);
    await finish();
    expect(docsText(view)).toBe('Later words');
    await view.click(save);
    expect(saves.mock.calls.map(([, body]) => body)).toEqual([
      { pageId: 'p', expectedVersion: 1, body: 'Opening draft' },
      { pageId: 'p', expectedVersion: 2, body: 'Later words' },
    ]);
  },
);

it('a different reader inherits neither the pending save nor its answer', async () => {
  const { view, startSave, Screen } = await openDraft(false);
  const finish = await startSave();
  await view.render(<Screen reader="alpha:q" />);
  expect(docsText(view)).toBeNull();
  await view.click(edit);
  await typeDocs(view, 'New reader');
  expect(view.host.querySelector(save)).toHaveProperty('disabled', false);
  await finish();
  expect(docsText(view)).toBe('New reader');
});

it.each(['docs.tree', 'docs.page'])('a denied %s refresh withdraws the editor', async (name) => {
  const { view, state, refresh } = await openDraft(false);
  state.denied = name;
  await refresh();
  expect(view.find('[data-outcome="denied"]')).not.toBeNull();
  expect(docsText(view)).toBeNull();
  expect(view.text()).not.toContain('Opening draft');
});

it('cancelling and reopening the page keeps the unanswered save separate from the new draft', async () => {
  const { view, startSave, saves } = await openDraft(true);
  const finish = await startSave();
  await view.click('[data-docs-act="cancel"]');
  await view.click(edit);
  await typeDocs(view, 'Reopened words');
  await view.click(save);
  expect(saves).toHaveBeenCalledTimes(1);
  await finish();
  expect(docsText(view)).toBe('Reopened words');
  await view.click(save);
  expect(saves.mock.calls[1]?.[1]).toEqual({
    pageId: 'p',
    expectedVersion: 1,
    body: 'Reopened words',
  });
});

it('a save answered before the refresh keeps the editor and later typing in place', async () => {
  const { view, state, startSave, refresh, saves } = await openDraft(false);
  const finish = await startSave();
  const held = deferredSave();
  state.wait = held.promise;
  await refresh();
  await typeDocs(view, 'While saving');
  const editor = view.find('[contenteditable]');
  await finish();
  expect(view.find('[contenteditable]')).toBe(editor);
  await typeDocs(view, 'After saving');
  await release(held);
  expect(docsText(view)).toBe('After saving');
  await view.click(save);
  expect(saves.mock.calls[1]?.[1]).toMatchObject({ expectedVersion: 2, body: 'After saving' });
});
