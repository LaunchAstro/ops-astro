// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { mount, settle } from './mount.tsx';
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
    return () => {
      listeners.delete(callback);
    };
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
      return () => {
        floors.delete(callback);
      };
    },
  };
  return { listeners, topics, rollup, floors };
}

function clientOf() {
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: () => Promise.resolve(new Response('{}')),
  });
  const state = { version: 1 };
  const reads: string[] = [];
  vi.spyOn(client, 'read').mockImplementation((name) => {
    reads.push(name);
    const value =
      name === 'session.capabilities'
        ? {
            ok: true,
            personId: 'p',
            businessKey: 'alpha',
            grants: [{ collection: 'docs', action: 'write' }],
          }
        : name === 'docs.tree'
          ? {
              ok: true,
              folders: [{ id: 'f', name: 'Folder', parentId: null }],
              pages: [
                { id: 'p', folderId: 'f', title: `Page ${state.version}`, version: state.version },
              ],
            }
          : {
              ok: true,
              document: {
                id: 'p',
                folderId: 'f',
                title: `Page ${state.version}`,
                body: 'Server words',
                version: state.version,
                updatedAt: '2026-12-01T00:00:00Z',
              },
            };
    return Promise.resolve({ ok: true, value });
  });
  return { client, state, reads };
}

it('a Docs signal refreshes the tree and chosen page while an unsaved editor stays mounted', async () => {
  const { listeners, topics, rollup, floors } = busOf();
  const { client, state, reads } = clientOf();
  const view = await mount(<DocsScreen client={client} grantKey="alpha:p" rollup={rollup} />);
  await view.click('[data-page-id="p"]');
  await settle();
  expect(topics).toContain('docs');
  const edit = view.all('button').find((button) => button.textContent === 'Edit');
  await act(() => {
    (edit as HTMLButtonElement).click();
  });
  await typeDocs(view, 'Unsent words');
  const editor = view.find('[contenteditable]');
  state.version = 2;
  const before = reads.filter((name) => name === 'docs.page').length;
  await act(async () => {
    for (const callback of listeners) callback('changed');
    await Promise.resolve();
  });
  await settle();
  expect(reads.filter((name) => name === 'docs.page').length).toBeGreaterThan(before);
  expect(view.text()).toContain('Page 2');
  expect(view.find('[contenteditable]')).toBe(editor);
  expect(docsText(view)).toBe('Unsent words');
  const floorBefore = reads.length;
  await act(async () => {
    for (const callback of floors) callback();
    await Promise.resolve();
  });
  await settle();
  expect(reads.length).toBeGreaterThan(floorBefore);
  expect(view.find('[contenteditable]')).toBe(editor);
  await view.unmount();
  expect(listeners.size).toBe(0);
  expect(floors.size).toBe(0);
});
