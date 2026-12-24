// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// U112: every field chosen on the one kept draft goes through Create by its
// owning command, client first; a refused client stops Create before anything
// else is written; and the doors carry their page's scope, which New task no
// longer puts on the draft: its client and the rest are picked by hand.

import { act } from 'react';
import { editDescription, saveDescription } from './rich-description-support.tsx';
import { afterEach, describe, expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { json, press, typeInto, unmountAll } from './perspective-support.tsx';
import { deferredResponse } from './internal-task-mentions-support.tsx';
import { tick, task as taskStub } from './task-page-stub.tsx';
import { NEW_ID, NEW_KEY, create, draft, store, valueOf, type Sent } from './draft-support.tsx';
import { doorContext, taskContext } from '../../apps/web/src/screens/task/task-prefill.ts';
import type { InternalTaskDetail } from '../../packages/core-wire/src/index.ts';
import { boardDoor } from '../../apps/web/src/screens/projects/ProjectsToolbar.tsx';
import { scopeOf } from '../../apps/web/src/screens/task/panel-host.ts';
import { prefilledDraft } from '../../apps/web/src/screens/task/task-draft.ts';

afterEach(unmountAll);

const CLIENT = '11111111-1111-4111-8111-111111111111';
const BOARD = '22222222-2222-4222-8222-222222222222';

/** Answers every part with the task's next revision, the project list, and refuses `refuse`. */
function api(
  refuse: readonly string[] = [],
  listClients = () =>
    Promise.resolve(json({ ok: true, clients: [{ clientId: CLIENT, name: 'Client A' }] })),
) {
  const sent: Sent[] = [];
  let revision = 1;
  const fetch = ((url: string | URL, init?: RequestInit) => {
    const to = String(url).replace(/^.*?(\/[a-z]+\/[a-z_]+)$/u, '$1');
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Sent['body'];
    sent.push({ to, body });
    // Who is creating the draft: this server names nobody, so it stays unassigned.
    if (to === '/team/list') return Promise.resolve(json({ ok: true, you: 'nobody', people: [] }));
    if (to === '/client/list') return listClients();
    if (to === '/task/board')
      return Promise.resolve(
        json({ ok: true, tasks: [{ id: BOARD, title: 'Website rebuild' }], viewer: 'p', owed: 0 }),
      );
    if (refuse.includes(to))
      return Promise.resolve(
        json({ refused: true, code: 'FORBIDDEN', names: ['client'], fixes: [] }, 403),
      );
    if (to === '/task/create')
      return Promise.resolve(json({ recordId: NEW_ID, revision: 1, detail: { key: NEW_KEY } }));
    if (to === '/task/comment')
      return Promise.resolve(
        json({
          recordId: NEW_ID,
          revision: body['expectedRevision'],
          detail: { commentId: '88888888-8888-4888-8888-888888888888' },
        }),
      );
    revision += 1;
    return Promise.resolve(json({ recordId: NEW_ID, revision, detail: {} }));
  }) as unknown as typeof globalThis.fetch;
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  const reads = new Set(['/task/board', '/client/list', '/team/list']);
  return { client, sent, writes: () => sent.filter((one) => !reads.has(one.to)) };
}

const SCOPE = { clientId: CLIENT, from: 'Client A' };

/** Focus the Client select, which reads the clients, then choose the one client. */
async function pickClient(view: Awaited<ReturnType<typeof draft>>['view']): Promise<void> {
  await act(() => {
    view.host.querySelector<HTMLSelectElement>('#panel-draft-client')?.focus();
  });
  await tick();
  await view.choose('#panel-draft-client', CLIENT);
}

/** Every field New task shows, chosen by hand: the page's client is not put on it. */
async function chooseAll(view: Awaited<ReturnType<typeof draft>>['view']): Promise<void> {
  await typeInto(view, '#panel-draft-name', 'Rebuild the booking page');
  await pickClient(view);
  await view.choose('#panel-draft-stage', 'enquiries');
  await editDescription(view, 'The booking form drops mobile users.');
  await saveDescription(view);
  await view.click('[data-page-link="set"]');
}

const HERE = (): string => `${window.location.pathname}${window.location.hash}`;

it('Enter keeps the saved client through Create when another client loads above it', async () => {
  const saved = { clientId: '33333333-3333-4333-8333-333333333333', name: 'Client B' };
  const clients = [{ clientId: CLIENT, name: 'Client A' }, saved];
  const reply = deferredResponse();
  let reads = 0;
  const server = api([], () =>
    ++reads === 1 ? Promise.resolve(json({ ok: true, clients })) : reply.promise,
  );
  const storage = store();
  const trigger = '#panel-draft-client-control';
  const menu = `${trigger}-menu`;
  const first = await draft({ client: server.client, storage });
  await typeInto(first.view, '#panel-draft-name', 'Synthetic task');
  await first.view.click(trigger);
  await first.view.click(`${menu} [role=option]:last-child`);
  expect(first.view.host.querySelector(trigger)?.textContent).toBe(saved.name);
  await first.view.click('[data-page-link="set"]');
  await first.view.unmount();

  const { view, outcome } = await draft({ client: server.client, storage });
  const button = view.host.querySelector<HTMLButtonElement>(trigger);
  await act(() => {
    button?.focus();
  });
  await press(view, trigger, 'Enter');
  expect(reads).toBe(2);
  expect(view.find(`${menu} .is-active`)?.textContent).toBe('The client it was filed from');
  await act(async () => {
    reply.resolve(json({ ok: true, clients }));
    await reply.promise;
  });
  expect(view.find(`${menu} [aria-selected=true]`)?.textContent).toBe(saved.name);
  const highlighted = view.find(`${menu} .is-active`);
  expect(button?.getAttribute('aria-activedescendant')).toBe(highlighted?.id);
  await press(view, trigger, 'Enter');
  const committed = button?.textContent;
  expect(server.writes()).toHaveLength(0);
  await create(view);
  expect(outcome.created).toBe(NEW_KEY);
  expect(server.writes()).toMatchObject([
    { to: '/task/create' },
    { to: '/task/set_party', body: { fields: { client: saved.clientId } } },
    {
      to: '/task/update',
      body: { expectedRevision: 2, fields: { page_link: expect.any(String) } },
    },
  ]);
  expect([highlighted?.textContent, committed]).toEqual([saved.name, saved.name]);
});

describe('Core 04 1: the one draft carries every chosen field to Create', () => {
  it('client, stage, description and page link survive a reopen and go out client first, with no project', async () => {
    const server = api();
    const storage = store();
    const first = await draft({ client: server.client, storage, scope: SCOPE });
    await chooseAll(first.view);
    await first.view.unmount();
    const again = await draft({ client: server.client, storage, scope: SCOPE });
    expect(again.view.find('#panel-draft-board')).toBeNull();
    expect(valueOf(again.view, '#panel-draft-client')).toBe(CLIENT);
    expect(valueOf(again.view, '#panel-draft-stage')).toBe('enquiries');
    expect(valueOf(again.view, '#panel-draft-description')).toBe(
      'The booking form drops mobile users.',
    );
    expect(again.view.find('[data-page-link="value"]')?.textContent).toBe(HERE());
    await create(again.view);
    expect(server.writes().map((one) => one.to)).toStrictEqual([
      '/task/create',
      '/task/set_party',
      '/task/set_stage',
      '/task/update',
    ]);
    const [made, party, stage, update] = server.writes();
    expect(made?.body['fields']).toStrictEqual({ title: 'Rebuild the booking page' });
    expect(party?.body).toMatchObject({ recordId: NEW_ID, fields: { client: CLIENT } });
    expect(stage?.body).toMatchObject({ fields: { stage: 'enquiries' }, expectedRevision: 2 });
    expect(update?.body).toMatchObject({
      fields: { description: 'The booking form drops mobile users.', page_link: HERE() },
      expectedRevision: 3,
    });
    expect(again.outcome.created).toBe(NEW_KEY);
    expect(storage.length).toBe(0);
  });

  it('a draft with no project chosen reads no task list before Create', async () => {
    const server = api();
    const { view } = await draft({ client: server.client });
    await typeInto(view, '#panel-draft-name', 'Quick one');
    await create(view);
    // The assignee's read (`team.list`) is the only other request.
    expect(server.sent.map((one) => one.to).filter((to) => to !== '/team/list')).toStrictEqual([
      '/task/create',
    ]);
  });
});

describe('Core 04 4: client scope is set before any content part', () => {
  it.each([['/task/set_party', 'the client, the stage, the description']])(
    'a refused %s stops Create there, names what was not added, and makes one task',
    async (path, named) => {
      const server = api([path]);
      const { view, outcome } = await draft({ client: server.client, scope: SCOPE });
      await typeInto(view, '#panel-draft-name', 'Scoped work');
      await pickClient(view);
      await view.choose('#panel-draft-stage', 'sales');
      await editDescription(view, 'Client words.');
      await saveDescription(view);
      await create(view);
      const sent = server.writes().map((one) => one.to);
      expect(sent.at(-1)).toBe(path);
      expect(sent.filter((to) => to === '/task/create')).toHaveLength(1);
      expect(sent).not.toContain('/task/update');
      expect(view.find('[data-draft-missed]')?.textContent).toBe(
        `Created ${NEW_KEY}; not added: ${named}. Add them on the task.`,
      );
      expect(outcome.created).toBeNull();
    },
  );
});

describe('Core 04 2: each door carries its page’s scope, never a fixed client', () => {
  it('the Tasks board door carries the board’s client; the draft takes neither it nor the project', () => {
    const door = document.createElement('button');
    for (const [name, value] of Object.entries(
      boardDoor(`/projects/?board=${BOARD}&client=${CLIENT}`, true),
    ))
      if (value !== undefined) door.setAttribute(name, value);
    const page = doorContext(door);
    expect(page).toMatchObject({ from: 'Tasks', clientId: CLIENT, boardId: BOARD });
    expect(prefilledDraft(scopeOf(page).prefill!)).toMatchObject({
      clientId: null,
      boardId: null,
      priority: null,
    });
  });

  it('an unscoped board door names no client and no project', () => {
    const door = document.createElement('button');
    for (const [name, value] of Object.entries(boardDoor('/projects/?board=none', true)))
      if (value !== undefined) door.setAttribute(name, value);
    expect(doorContext(door)).toMatchObject({ clientId: null });
    expect(doorContext(door)).not.toHaveProperty('boardId');
  });

  it('New task from a task names its client, stage and priority; the draft takes none of them', () => {
    const task = taskStub({
      client: CLIENT,
      stage: 'trust',
      priority: 3,
      board: { readable: true, id: BOARD, title: 'Website rebuild' },
    }) as unknown as InternalTaskDetail;
    const prefill = scopeOf(taskContext(task)).prefill!;
    expect(prefill).toMatchObject({ clientId: CLIENT, stage: 'trust', priority: 3 });
    expect(prefilledDraft(prefill)).toMatchObject({
      clientId: null,
      boardId: null,
      stage: null,
      priority: null,
      why: null,
    });
  });

  it('a board the reader cannot open is not carried', () => {
    const task = taskStub({ board: { readable: false } }) as unknown as InternalTaskDetail;
    expect(scopeOf(taskContext(task)).prefill?.boardId).toBeNull();
  });
});
