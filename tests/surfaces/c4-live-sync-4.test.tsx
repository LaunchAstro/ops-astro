// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// C4 live-sync 4 (LIVE-SYNC.md, acceptance 4): B has an unsaved title edit
// when A renames the task. B's text is untouched, B sees that the task
// changed, and B's save meets `VERSION_STALE`: an edit begun at revision N is
// offered at N, and nothing is merged for B. The regions B is not editing
// (the status, the comments) keep updating under the draft, and the notice
// says who changed what, from the re-read.

import { act } from 'react';
import { expect, it } from 'vitest';
import { TaskDetailScreen } from '../../apps/web/src/screens/TaskDetail.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount } from './mount.tsx';

const ID = '22222222-2222-4222-8222-222222222222';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The people this reader can list: not whoever made the last change unseen. */
const PEOPLE = [
  { personId: 'p-ana', name: 'Ana Bell' },
  { personId: 'p-bo', name: 'Bo Reyes' },
];

/** Bo made the task: his actor, which the audit records, is not his person. */
const CREATED = {
  at: '2026-09-29T09:00:00Z',
  actorId: 'a-bo',
  personId: 'p-bo',
  actorKind: 'person',
  actorName: 'Bo Reyes',
  operation: 'task.create',
};

/** One task, a stream the case writes into, and an update checked against the revision. */
function server() {
  const task = {
    id: ID,
    key: 'TSK-2',
    title: 'As it began',
    description: null,
    state: { id: 's1', key: 'active', label: 'Active', machineCategory: 'started' },
    assignee: null,
    due: null,
    priority: null,
    completedAt: null,
    revision: 1,
    history: [CREATED],
    comments: [] as Record<string, unknown>[],
  };
  const offered: number[] = [];
  const encoder = new TextEncoder();
  let stream: ReadableStreamDefaultController<Uint8Array> | null = null;
  const route = (at: string, body: string): Response => {
    if (/\/(person\/list|task\/mentionable)$/u.test(at)) return json({ ok: true, persons: PEOPLE });
    if (at.includes('/live?'))
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller;
          },
        }),
      );
    if (at.endsWith('/task/read')) return json({ ok: true, task: { ...task } });
    if (at.endsWith('/task/update')) {
      const { expectedRevision } = JSON.parse(body) as { expectedRevision: number };
      offered.push(expectedRevision);
      return json(
        { refused: true, code: 'VERSION_STALE', names: [], fixes: ['Read the task again.'] },
        409,
      );
    }
    throw new Error(`unrouted ${at}`);
  };
  // A read takes a tick, as over a network, so the page's loading state is drawn.
  const fetch = (async (url: string | URL, init?: RequestInit) => {
    if (String(url).endsWith('/task/read')) await pause();
    return route(String(url), String(init?.body));
  }) as unknown as typeof globalThis.fetch;
  const invalidate = (): void => {
    task.revision += 1;
    stream?.enqueue(encoder.encode(`event: invalidate\ndata: task:${ID}\n\n`));
  };
  return { fetch, offered, task, invalidate };
}

function rename(api: ReturnType<typeof server>, title: string): void {
  api.task.title = title;
  api.invalidate();
}

/** Ana moves the task on and says so, recorded as the server would. */
function moveOn(api: ReturnType<typeof server>): void {
  const { task } = api;
  task.state = { id: 's2', key: 'done', label: 'Done', machineCategory: 'completed' };
  task.comments.push({
    id: 'c-ana',
    audience: 'internal',
    comment_type: 'note',
    author: 'Ana Bell',
    posted_at: '2026-09-30T01:00:00Z',
    body: 'Moved it on',
  });
  task.history.push(
    // Ana's actor, which the audit records, is not her person: named by the person.
    {
      at: '2026-09-30T01:00:00Z',
      actorId: 'a-ana',
      personId: 'p-ana',
      actorKind: 'person',
      actorName: 'Ana Bell',
      operation: 'task.move',
    },
    // Someone this reader cannot list: named as nobody in particular.
    {
      at: '2026-09-30T01:00:01Z',
      actorId: 'a-unlisted',
      personId: 'p-unlisted',
      actorKind: 'person',
      actorName: 'Cy Unlisted',
      operation: 'task.comment',
    },
  );
  api.invalidate();
}

const pause = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

async function until(say: string, check: () => boolean, deadline = Date.now() + 2000) {
  if (check()) return;
  if (Date.now() > deadline) throw new Error(`never happened: ${say}`);
  await act(async () => {
    await pause();
  });
  await until(say, check, deadline);
}

it('C4 live-sync 4: an unsaved edit is untouched, the change is shown, and its save meets VERSION_STALE', async () => {
  const api = server();
  const client = new OperationsClient({
    origin: '',
    businessKey: 'b',
    signedIn: true,
    fetch: api.fetch,
  });
  const page = await mount(<TaskDetailScreen client={client} grantKey="b:g" taskKey={ID} />);
  await until('the page', () => page.find('#task-title') !== null);
  const title = (): string => (page.find('#task-title') as HTMLInputElement).value;

  await page.type('#task-title', 'My unsaved title');
  expect(page.find('[data-live="changed"]')).toBeNull();
  rename(api, 'Somebody renamed it');
  await until('B sees that it changed', () => page.find('[data-live="changed"]') !== null);
  expect(title()).toBe('My unsaved title');

  await page.click('[data-draft-resolve="save"]');
  await until(
    'the save meets VERSION_STALE',
    () => page.find('[data-conflict="version"]') !== null,
  );
  expect(api.offered).toEqual([1]);
  expect(title()).toBe('My unsaved title');
  await page.unmount();
});

it('C4 live-sync 4: regions not being edited keep updating under a draft, and the notice says who changed what', async () => {
  const api = server();
  const client = new OperationsClient({
    origin: '',
    businessKey: 'b',
    signedIn: true,
    fetch: api.fetch,
  });
  const page = await mount(<TaskDetailScreen client={client} grantKey="b:g" taskKey={ID} />);
  await until('the page', () => page.find('#task-title') !== null);
  const title = (): string => (page.find('#task-title') as HTMLInputElement).value;

  await page.type('#task-title', 'My unsaved title');
  const input = page.find('#task-title');
  moveOn(api);
  await until(
    'the comment arrives under the draft',
    () => page.find('[data-comment-id="c-ana"]') !== null,
  );
  expect(title()).toBe('My unsaved title');
  // The same input: the page stayed mounted under the re-read.
  expect(page.find('#task-title')).toBe(input);
  expect(page.find('[data-draft-resolve="choice"]')).not.toBeNull();
  expect(page.host.textContent).toContain('Done');
  expect(page.find('[data-live-who]')?.textContent).toBe('Ana Bell, someone');
  expect(page.find('[data-live-what]')?.textContent).toBe('status, a comment');
  await page.unmount();
});

it('C4 live-sync 4: an edit typed back to where it began is no edit, and the form shows the task as last read', async () => {
  const api = server();
  const client = new OperationsClient({
    origin: '',
    businessKey: 'b',
    signedIn: true,
    fetch: api.fetch,
  });
  const page = await mount(<TaskDetailScreen client={client} grantKey="b:g" taskKey={ID} />);
  await until('the page', () => page.find('#task-title') !== null);
  const title = (): string => (page.find('#task-title') as HTMLInputElement).value;

  await page.type('#task-title', 'My unsaved title');
  rename(api, 'Somebody renamed it');
  await until('B sees that it changed', () => page.find('[data-live="changed"]') !== null);
  await page.type('#task-title', 'As it began');
  await until('no unsaved edit', () => page.find('[data-draft-resolve="choice"]') === null);
  expect(title()).toBe('Somebody renamed it');
  await page.unmount();
});
