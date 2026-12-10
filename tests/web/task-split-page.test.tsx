// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { TaskDetailScreen } from '../../apps/web/src/screens/TaskDetail.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount } from '../surfaces/mount.tsx';
import { task, tick } from './task-page-stub.tsx';
import { json } from './perspective-support.tsx';

afterEach(() => vi.unstubAllEnvs());

function serving(over: Record<string, unknown> = {}) {
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  const fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const path = String(url);
    if (path.endsWith('/task/read')) return json({ task: task(over) });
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
  return { client, sent };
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
        at: '2026-12-10T02:00:00Z',
        actorName: 'Ada',
        actorKind: 'person',
        personId: 'ada',
        audience: 'internal',
        kind: 'note',
        body: 'A message',
        signals: [],
        parentId: null,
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
