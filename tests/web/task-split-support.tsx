// SPDX-License-Identifier: AGPL-3.0-only
import { vi } from 'vitest';
import { TaskDetailScreen } from '../../apps/web/src/screens/TaskDetail.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount } from '../surfaces/mount.tsx';
import { task, tick, NOT_FOUND } from './task-page-stub.tsx';
import { json } from './perspective-support.tsx';

interface ServerOptions {
  readonly clients?: readonly { clientId: string; name: string }[];
  readonly live?: () => Response;
  readonly duplicate?: (body: Record<string, unknown>) => Promise<Response>;
  readonly comment?: () => Promise<Response>;
  /** What `session.capabilities` lists for this person, each `collection:action`; none by default. */
  readonly grants?: readonly string[];
  /** The capability read's answer in place of `grants`: an outage, say. */
  readonly capabilities?: () => Response;
  readonly execution?: unknown;
  /** The answer to a write named here by its path's end, `task/restart`. */
  readonly answers?: Readonly<Record<string, () => Response>>;
}

const capabilitiesOf = (grants: readonly string[]) => ({
  ok: true,
  personId: 'person-ada',
  businessKey: 'alpha',
  grants: grants.map((pair) => {
    const [collection, action] = pair.split(':');
    return { collection, action };
  }),
});

/** What was sent to the path ending in `end`, `task/restart`, in order. */
export const bodyOf = (
  sent: readonly { path: string; body: Record<string, unknown> }[],
  end: string,
) => sent.filter((one) => one.path.endsWith(`/${end}`)).map((one) => one.body);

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
    if (path.includes('/live?') && options.live) return options.live();
    if (path.includes('/live')) return new Response(null, { status: 503 });
    if (path.endsWith('/task/execution')) return json(options.execution ?? { ok: false });
    if (path.endsWith('/session/capabilities'))
      return options.capabilities?.() ?? json(capabilitiesOf(options.grants ?? []));
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    sent.push({ path, body });
    const answer = Object.entries(options.answers ?? {}).find(([end]) => path.endsWith(`/${end}`));
    if (answer !== undefined) return answer[1]();
    if (path.endsWith('/task/duplicate') && options.duplicate) return options.duplicate(body);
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

export function taskEvents() {
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  return {
    live: () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller;
          },
        }),
      ),
    invalidate: () => {
      if (!stream) throw new Error('No live task subscription');
      stream.enqueue(new TextEncoder().encode(`event: invalidate\ndata: task:${task().id}\n\n`));
    },
  };
}

export function duplicateRegister(success: () => Response) {
  const ids = new Set<string>();
  const destinations: unknown[] = [];
  const names: string[] = [];
  const links: unknown[] = [];
  let lose = true;
  const duplicate = (body: Record<string, unknown>) => {
    const id = String(body['operationId']);
    if (!ids.has(id)) {
      ids.add(id);
      destinations.push(body['client']);
      names.push(...(body['stepNames'] as string[]));
      links.push(body['recordId']);
    }
    if (lose) {
      lose = false;
      return Promise.reject(new TypeError('Lost reply'));
    }
    return Promise.resolve(success());
  };
  return { destinations, names, links, duplicate };
}
