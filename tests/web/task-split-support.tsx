// SPDX-License-Identifier: AGPL-3.0-only
import { vi } from 'vitest';
import { TaskDetailScreen } from '../../apps/web/src/screens/TaskDetail.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount } from '../surfaces/mount.tsx';
import { task, tick, NOT_FOUND } from './task-page-stub.tsx';
import { json } from './perspective-support.tsx';

interface ServerOptions {
  readonly clients?: readonly { clientId: string; name: string }[];
  readonly comment?: () => Promise<Response>;
}

export function serving(over: Record<string, unknown> = {}, options: ServerOptions = {}) {
  let absent = false;
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  const respond = (url: string | URL, init?: RequestInit) => {
    const path = String(url);
    if (path.endsWith('/task/read'))
      return absent
        ? new Response(JSON.stringify(NOT_FOUND), { status: 404 })
        : json({ task: task(over) });
    if (path.endsWith('/preference/read')) return json({ preferences: {} });
    if (path.endsWith('/client/list')) return json({ clients: options.clients ?? [] });
    if (path.endsWith('/person/list') || path.endsWith('/task/mentionable'))
      return json({ persons: [] });
    if (path.endsWith('/task/board')) return json({ tasks: [] });
    if (path.endsWith('/task/queue')) return json({ queue: [], alerts: [], outages: [] });
    if (path.includes('/live')) return new Response(null, { status: 503 });
    if (path.endsWith('/task/execution')) return json({ ok: false });
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    sent.push({ path, body });
    if (path.endsWith('/task/comment') && options.comment !== undefined) return options.comment();
    return json({
      recordId: task().id,
      revision: 5,
      detail: { batchId: 'batch-one', deleted: 1, key: 'T-49' },
    });
  };
  const fetch = vi.fn((url: string | URL, init?: RequestInit) =>
    Promise.resolve(respond(url, init)),
  );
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

export async function page(over: Record<string, unknown> = {}, options: ServerOptions = {}) {
  vi.stubEnv('VITE_OPS_TASK_SPLIT', 'true');
  const server = serving(over, options);
  const view = await mount(
    <TaskDetailScreen client={server.client} grantKey="alpha:member" taskKey={task().key} />,
  );
  await tick();
  return { view, ...server };
}

export const clientMessage = {
  id: 'client-message',
  posted_at: '2026-12-10T02:00:00Z',
  audience: 'client',
  comment_type: 'client',
  body: 'A client message',
  parent: null,
  author: 'actor-ada',
  authorName: 'Ada',
  signal: null,
  own: false,
  source: 'person',
  edited_at: null,
};
