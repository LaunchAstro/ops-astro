// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { TaskDetailScreen } from '../../apps/web/src/screens/TaskDetail.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount } from '../surfaces/mount.tsx';
import { task, tick, NOT_FOUND } from './task-page-stub.tsx';
import { json } from './perspective-support.tsx';
import { TaskSplit } from '../../apps/web/src/screens/task/TaskSplit.tsx';
import { useLayoutStore } from '../../apps/web/src/shell/layout-store.ts';
import type { Session } from '../../apps/web/src/session/token.ts';

afterEach(() => vi.unstubAllEnvs());

function serving(over: Record<string, unknown> = {}) {
  let absent = false;
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  const fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const path = String(url);
    if (path.endsWith('/task/read'))
      return absent
        ? new Response(JSON.stringify(NOT_FOUND), { status: 404 })
        : json({ task: task(over) });
    if (path.endsWith('/preference/read')) return json({ preferences: {} });
    if (path.endsWith('/client/list')) return json({ clients: [] });
    if (path.endsWith('/person/list') || path.endsWith('/task/mentionable'))
      return json({ persons: [] });
    if (path.endsWith('/task/board')) return json({ tasks: [] });
    if (path.endsWith('/task/queue')) return json({ queue: [], alerts: [], outages: [] });
    if (path.includes('/live')) return new Response(null, { status: 503 });
    if (path.endsWith('/task/execution')) return json({ ok: false });
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    sent.push({ path, body });
    return json({ recordId: task().id, revision: 5, detail: { batchId: 'batch-one', deleted: 1 } });
  });
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: fetch as typeof globalThis.fetch,
  });
  return {
    client,
    sent,
    disappear: () => {
      absent = true;
    },
  };
}

async function page(over: Record<string, unknown> = {}) {
  vi.stubEnv('VITE_OPS_TASK_SPLIT', 'true');
  const server = serving(over);
  const view = await mount(
    <TaskDetailScreen client={server.client} grantKey="alpha:member" taskKey={task().key} />,
  );
  await tick();
  return { view, ...server };
}

it('opens the preview as the dock field editors left and Internal conversation right', async () => {
  const { view } = await page();
  expect(view.find('.dsplit__task [data-panel-field="name"]')).not.toBeNull();
  expect(view.find('.dsplit__task .dtp__fields')).not.toBeNull();
  expect(view.find('.dsplit__chat [data-comments]')).not.toBeNull();
  expect(view.find('.dsplit__chat [role="tab"][aria-selected="true"]')?.textContent).toContain(
    'Internal',
  );
  expect(view.find('[aria-label="Resize task conversation"]')).not.toBeNull();
  expect(view.find('[data-history]')).toBeNull();
});

it('leaves the existing task page active when the preview flag is off', async () => {
  const server = serving();
  const view = await mount(
    <TaskDetailScreen client={server.client} grantKey="alpha:member" taskKey={task().key} />,
  );
  expect(view.find('.dsplit')).toBeNull();
  expect(view.find('[data-history]')).not.toBeNull();
});

it('opens the keyboard menu with disabled Archive and confirms bin then restores its batch', async () => {
  const { view, sent } = await page();
  await view.click('[aria-label="More actions"]');
  expect(view.find('[role="menuitem"][aria-disabled="true"]')?.textContent).toContain('Archive');
  await view.click('[data-task-action="delete"]');
  expect(view.text()).toContain('Delete Proj-Verity-Pacing?');
  await view.click('[data-confirm-delete]');
  expect(view.text()).toContain('1 task moved to the bin.');
  expect(view.find('.dsplit')?.getAttribute('data-task-state')).toBe('binned');
  await view.click('[data-task-undo]');
  expect(sent.find((entry) => entry.path.endsWith('/task/restore'))?.body['batchId']).toBe(
    'batch-one',
  );
});

it('copies the task address with a receipt', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const { view } = await page();
  await view.click('[aria-label="More actions"]');
  await view.click('[data-task-action="copy"]');
  expect(writeText).toHaveBeenCalledWith(expect.stringContaining('/task/Proj-Verity-Pacing'));
  expect(view.text()).toContain('Link copied.');
});

it('keeps the restore batch after a reread sees its own deletion without showing task content', async () => {
  const { view, client, sent, disappear } = await page();
  await view.click('[aria-label="More actions"]');
  await view.click('[data-task-action="delete"]');
  await view.click('[data-confirm-delete]');
  disappear();
  await view.render(
    <TaskDetailScreen client={client} grantKey="alpha:member" taskKey={task().key} changes={1} />,
  );
  await tick();
  expect(view.text()).toContain('In the bin.');
  expect(view.find('[data-panel-field="name"]')).toBeNull();
  await view.click('[data-task-restore]');
  expect(sent.find((entry) => entry.path.endsWith('/task/restore'))?.body['batchId']).toBe(
    'batch-one',
  );
});

it('groups recorded activity by day and filters conversation out of Work only', async () => {
  const { view } = await page({
    history: [
      {
        at: '2026-12-10T01:00:00Z',
        actorName: 'Ada',
        actorKind: 'person',
        operation: 'task.update',
        changed: ['due'],
      },
    ],
    comments: [
      {
        id: 'comment-one',
        posted_at: '2026-12-10T02:00:00Z',
        actorName: 'Ada',
        actorKind: 'person',
        personId: 'ada',
        audience: 'internal',
        comment_type: 'note',
        body: 'A message',
        signals: [],
        parent: null,
        author: 'actor-ada',
        authorName: 'Ada',
        signal: null,
        own: false,
        source: 'person',
        edited_at: null,
      },
    ],
  });
  expect(view.find('[data-activity]')?.textContent).toContain('Due date changed');
  expect(view.find('[data-activity-comment="comment-one"]')).not.toBeNull();
  await view.click('[data-activity-filter="work"]');
  expect(view.find('[data-activity-comment="comment-one"]')).toBeNull();
  expect(view.find('[data-activity]')?.textContent).toContain('Due date changed');
});

it('sizes the chat from the left edge by keyboard and resets on Home and double click', async () => {
  const { view } = await page();
  const grip = view.find('[aria-label="Resize task conversation"]');
  expect(grip).not.toBeNull();
  const start = Number(grip?.getAttribute('aria-valuenow'));
  await act(() =>
    grip?.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowLeft', shiftKey: true }),
    ),
  );
  expect(Number(grip?.getAttribute('aria-valuenow'))).toBe(start + 64);
  await act(() => grip?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
  expect(Number(grip?.getAttribute('aria-valuenow'))).toBe(start);
});

it('clamps stored widths, saves on release, restores on reload and drops another person’s layout', async () => {
  const stored = new Map<string, string>();
  const storage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => {
      stored.set(key, value);
    },
    removeItem: (key: string) => {
      stored.delete(key);
    },
  };
  const requests: Record<string, unknown>[] = [];
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (async (url, init) => {
      if (String(url).endsWith('/preference/read')) return new Promise<Response>(() => {});
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return json({ recordId: null, revision: null });
    }) as typeof fetch,
  });
  const ada: Session = { businessKey: 'alpha', email: 'ada@example.test', portal: null };
  function Layout(props: { readonly session: Session }) {
    const store = useLayoutStore(client, props.session, storage);
    return <TaskSplit store={store} task="Task" chat="Conversation" binned={false} />;
  }
  const view = await mount(<Layout session={ada} />);
  const value = () => Number(view.find('[role="separator"]')?.getAttribute('aria-valuenow'));
  const key = async (name: string, shiftKey = false) =>
    act(() =>
      view
        .find('[role="separator"]')
        ?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: name, shiftKey })),
    );
  const initial = value();
  await key('ArrowLeft', true);
  expect(value()).toBe(initial + 64);
  expect(requests[0]).toMatchObject({ preference: 'task.chatWidth', value: initial + 64 });
  expect(requests[0]).not.toHaveProperty('person');
  await view.unmount();
  const reloaded = await mount(<Layout session={ada} />);
  expect(Number(reloaded.find('[role="separator"]')?.getAttribute('aria-valuenow'))).toBe(
    initial + 64,
  );
  await reloaded.render(<Layout session={{ ...ada, email: 'bo@example.test' }} />);
  expect(Number(reloaded.find('[role="separator"]')?.getAttribute('aria-valuenow'))).toBe(initial);
  const clamped = await mount(
    <TaskSplit
      store={{ layout: { 'task.chatWidth': 100000 }, save: vi.fn() }}
      task="Task"
      chat="Conversation"
      binned={false}
    />,
  );
  expect(Number(clamped.find('[role="separator"]')?.getAttribute('aria-valuenow'))).toBe(
    Math.floor(window.innerWidth * 0.6),
  );
});

it('moves keyboard focus through the menu and returns it on Escape and cancel', async () => {
  const { view, sent } = await page();
  await view.click('[aria-label="More actions"]');
  expect(document.activeElement?.textContent).toBe('Copy link');
  await act(() =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, key: 'End' }),
    ),
  );
  expect(document.activeElement?.textContent).toBe('Delete…');
  await act(() =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }),
    ),
  );
  expect(view.find('[role="menu"]')).toBeNull();
  expect(document.activeElement?.getAttribute('aria-label')).toBe('More actions');
  await view.click('[aria-label="More actions"]');
  await view.click('[data-task-action="delete"]');
  expect(document.activeElement?.textContent).toBe('Cancel');
  await act(() => (document.activeElement as HTMLButtonElement).click());
  expect(view.find('[data-confirm-delete]')).toBeNull();
  expect(sent).toHaveLength(0);
});
