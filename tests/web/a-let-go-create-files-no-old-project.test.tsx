// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// A Create saved from before Tasks replaced Projects keeps its project only
// while it is still being recovered. Once the person lets it go, the next
// Create from the same open panel files no project.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { DraftPanel } from '../../apps/web/src/screens/task/DraftPanel.tsx';
import { emptyDraft, keepDraft, newAttempt } from '../../apps/web/src/screens/task/task-draft.ts';
import type { OperationsClient } from '../../apps/web/src/operations/client.ts';

const PERSON = 'person-1';
const BOARD = '22222222-2222-4222-8222-222222222222';
const TASK = '33333333-3333-4333-8333-333333333333';

let root: Root | null = null;
afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

function memoryStorage(): Storage {
  const held = new Map<string, string>();
  return {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
    removeItem: (key: string) => void held.delete(key),
  } as unknown as Storage;
}

/** Refuses every write until `granted`, then answers a new task. */
function server() {
  const state = { granted: false, sent: [] as string[] };
  const client = {
    newOperationId: () => 'new-attempt-0001',
    mutate: (command: string) => {
      state.sent.push(command);
      return Promise.resolve(
        state.granted
          ? {
              ok: true,
              value: {
                recordId: TASK,
                revision: command === 'task.create' ? 1 : 2,
                detail: command === 'task.create' ? { key: 'TASK-1' } : {},
              },
            }
          : { refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] },
      );
    },
  } as unknown as OperationsClient;
  return { client, state };
}

async function mount(client: OperationsClient, storage: Storage) {
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(() => {
    root?.render(
      createElement(DraftPanel, {
        client,
        storage,
        person: PERSON,
        scope: { clientId: null, from: 'Tasks' },
        onCreated: () => {},
        onClose: () => {},
        hold: () => () => true,
      } as unknown as Parameters<typeof DraftPanel>[0]),
    );
  });
  return async (which: string): Promise<void> => {
    const button = host.querySelector<HTMLButtonElement>(`[data-draft="${which}"]`);
    expect(button).not.toBeNull();
    await act(() => button?.click());
  };
}

it('after letting an old Create go, the next Create sends no task.move', async () => {
  const storage = memoryStorage();
  const draft = { ...emptyDraft(null), title: 'Old retained words', boardId: BOARD };
  keepDraft(storage, PERSON, draft, newAttempt('old-attempt-0001'));
  const { client, state } = server();
  const press = await mount(client, storage);
  await press('create');
  await press('let-go');
  state.granted = true;
  state.sent.length = 0;
  await press('create');
  expect(state.sent[0]).toBe('task.create');
  expect(state.sent).not.toContain('task.move');
});
