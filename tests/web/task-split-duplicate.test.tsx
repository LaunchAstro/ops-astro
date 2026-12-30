// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { TaskDetailScreen } from '../../apps/web/src/screens/TaskDetail.tsx';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { json } from './perspective-support.tsx';
import { task, tick } from './task-page-stub.tsx';
import { deferredResponse } from './internal-task-mentions-support.tsx';
import { duplicateRegister, serving, taskEvents } from './task-split-support.tsx';

afterEach(() => vi.unstubAllEnvs());

type Body = Record<string, unknown>;
type Door = 'menu' | 'field';
const create = '[data-duplicate="create"]';
const cancel = '[data-duplicate="cancel"]';
const clients = ['first', 'second', 'third'].map((name) => ({ name, clientId: name }));
const steps = ['Prepare', 'Review'].map((title) => ({
  id: title,
  key: title,
  title,
  state: null,
  done: false,
  archived: null,
  awaitingApproval: false,
  assignee: null,
  revision: 1,
}));
const success = () => json({ recordId: 'copy', revision: 1, detail: { key: 'T-49' } });

async function split(duplicate: (body: Body) => Promise<Response>) {
  vi.stubEnv('VITE_OPS_TASK_SPLIT', 'true');
  const source = { ...task(), client: 'first', clientSet: true, hasContent: true, steps };
  const { live, invalidate } = taskEvents();
  const { client, sent } = serving(source, { clients, duplicate, live });
  const open = vi.fn();
  const screen = (changes = 0, grantKey = 'alpha:member', taskKey = task().key) => (
    <TaskDetailScreen
      client={client}
      grantKey={grantKey}
      taskKey={taskKey}
      changes={changes}
      onOpenTask={open}
    />
  );
  const view = await mount(screen());
  await tick();
  const requests = () =>
    sent.filter((item) => item.path.endsWith('/task/duplicate')).map((item) => item.body);
  return { view, open, screen, requests, source, invalidate };
}

async function start(view: Mounted, door: Door) {
  if (door === 'menu') {
    await view.click('[aria-label="More actions"]');
    await view.click('[data-task-action="duplicate"]');
  } else {
    await view.click('[aria-label="Why the client is locked"]');
    await view.click('[data-panel-field="duplicate"]');
  }
  await view.choose('[id$="duplicate-client"]', 'second');
}

async function dismiss(view: Mounted, door: Door) {
  if (door === 'menu') {
    await act(() =>
      view.host
        .querySelector<HTMLButtonElement>(create)
        ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
  } else {
    await view.click(cancel);
  }
  expect(view.host.querySelector<HTMLButtonElement>(create)).toBeNull();
}

it.each([
  ['menu', 'field'],
  ['field', 'menu'],
  ['menu', 'menu'],
  ['field', 'field'],
] as const)('replays a committed copy from %s through %s', async (first, next) => {
  const store = duplicateRegister(success);
  const { view, open, requests, invalidate, source } = await split(store.duplicate);
  await start(view, first);
  await view.click(create);
  expect(view.text()).toContain('Lost reply');
  await dismiss(view, first);
  expect(open).not.toHaveBeenCalled();
  source.revision = 5;
  await act(invalidate);
  await tick();
  expect(view.host.querySelector<HTMLElement>('.dpage')?.dataset['revision']).toBe('5');
  await start(view, next);
  await view.click(create);
  const [original, retry] = requests();
  expect(requests()).toHaveLength(2);
  expect(original?.['operationId']).toBeTypeOf('string');
  expect(original).toMatchObject({
    recordId: task().id,
    client: 'second',
    title: task().title,
    stepNames: ['Prepare', 'Review'],
    confirmCarried: false,
  });
  expect.soft(retry).toStrictEqual(original);
  expect.soft(store.destinations).toStrictEqual(['second']);
  expect.soft(store.names).toStrictEqual(['Prepare', 'Review']);
  expect.soft(store.links).toStrictEqual([task().id]);
  expect(open.mock.calls).toStrictEqual([['T-49']]);
});

const lost = () => Promise.reject<Response>(new TypeError('Lost reply'));
const refusal = (code: string) =>
  json({ refused: true, code, names: ['title'], fixes: ['Check the title'] }, 409);
const idsOf = (requests: Body[]) => requests.map((body) => body['operationId']);

it('keeps independent unanswered shells and releases only the refused one', async () => {
  const { view, requests } = await split((body) =>
    body['client'] === 'third' ? Promise.resolve(refusal('CLIENT_LOCKED')) : lost(),
  );
  await start(view, 'menu');
  await view.click(create);
  await dismiss(view, 'menu');
  await start(view, 'field');
  await view.type('[id$="duplicate-title"]', 'Edited');
  await view.click(create);
  await view.type('[id$="duplicate-title"]', task().title);
  await view.type('[id$="duplicate-step-1"]', 'Check');
  await view.click(create);
  await view.type('[id$="duplicate-step-1"]', 'Review');
  await view.choose('[id$="duplicate-client"]', 'third');
  await view.click(create);
  await view.click(create);
  await view.choose('[id$="duplicate-client"]', 'second');
  await view.click(create);
  const bodies = requests();
  expect(bodies).toHaveLength(6);
  expect(bodies[1]).toMatchObject({ title: 'Edited' });
  expect(bodies[2]).toMatchObject({ stepNames: ['Prepare', 'Check'] });
  expect(bodies[3]).toMatchObject({ client: 'third' });
  expect(new Set(idsOf(bodies.slice(0, 5))).size).toBe(5);
  expect(bodies[5]).toStrictEqual(bodies[0]);
});

it('requires fresh confirmation after Cancel and replays the confirmed request', async () => {
  const { view, requests } = await split((body) =>
    body['confirmCarried'] ? lost() : Promise.resolve(refusal('CARRIED_TEXT_NAMES_CLIENT')),
  );
  await start(view, 'field');
  await view.click(create);
  await view.click('[id$="duplicate-confirm"]');
  await view.click(create);
  await view.click(cancel);
  expect(requests()).toHaveLength(2);
  await start(view, 'menu');
  await view.click(create);
  expect(view.host.querySelector<HTMLButtonElement>(create)?.disabled).toBe(true);
  await view.click('[id$="duplicate-confirm"]');
  await view.click(create);
  const bodies = requests();
  expect(bodies.map((body) => body['confirmCarried'])).toStrictEqual([false, true, false, true]);
  expect(new Set(idsOf(bodies.slice(0, 3))).size).toBe(3);
  expect(bodies[3]).toStrictEqual(bodies[1]);
});

it.each([
  ['menu', 'field'],
  ['field', 'menu'],
] as const)(
  'holds pending %s through refresh and shows late success in %s before another copy',
  async (first, next) => {
    const reply = deferredResponse();
    const { view, open, requests, source, invalidate } = await split(
      vi.fn(() => Promise.resolve(success())).mockImplementationOnce(() => reply.promise),
    );
    await start(view, first);
    await view.click(create);
    await dismiss(view, first);
    source.revision = 5;
    await act(invalidate);
    await tick();
    expect(view.host.querySelector<HTMLElement>('.dpage')?.dataset['revision']).toBe('5');
    await start(view, first);
    expect(view.host.querySelector<HTMLButtonElement>(create)?.disabled).toBe(true);
    await view.click(create);
    await dismiss(view, first);
    await start(view, next);
    expect(view.host.querySelector<HTMLButtonElement>(create)?.disabled).toBe(true);
    await view.click(create);
    expect(requests()).toHaveLength(1);
    const focus = document.activeElement;
    await act(() => reply.resolve(success()));
    await tick();
    expect(document.activeElement).toBe(focus);
    expect(open).not.toHaveBeenCalled();
    expect(view.text()).toContain('Duplicated as T-49.');
    await view.click(create);
    expect(requests()).toHaveLength(1);
    await view.click('[data-duplicate="another"]');
    await view.click(create);
    expect(new Set(idsOf(requests())).size).toBe(2);
    expect(open.mock.calls).toStrictEqual([['T-49']]);
  },
);

it('allows one concurrent send and releases a late denial without opening', async () => {
  const reply = deferredResponse();
  const { view, open, requests } = await split(
    vi.fn(() => Promise.resolve(success())).mockImplementationOnce(() => reply.promise),
  );
  await start(view, 'menu');
  const button = view.host.querySelector<HTMLButtonElement>(create);
  if (!button) throw new Error('Missing Create button');
  await act(() => {
    button.click();
    button.click();
  });
  await dismiss(view, 'menu');
  await act(() => reply.resolve(refusal('SCOPE_NOT_GRANTED')));
  expect(requests()).toHaveLength(1);
  expect(open).not.toHaveBeenCalled();
  await start(view, 'field');
  await view.click(create);
  expect(new Set(idsOf(requests())).size).toBe(2);
});

it.each(['task', 'grant'])(
  'retires unanswered IDs on a %s change even when returning',
  async (scope) => {
    const { view, requests, screen, source } = await split(lost);
    await start(view, 'menu');
    await view.click(create);
    await dismiss(view, 'menu');
    if (scope === 'task') Object.assign(source, { id: 'other', key: 'Other' });
    await view.render(scope === 'task' ? screen(1, 'alpha:member', 'Other') : screen(1, 'other'));
    await tick();
    await start(view, 'field');
    await view.click(create);
    Object.assign(source, { id: task().id, key: task().key });
    await view.render(screen(2));
    await tick();
    await start(view, 'menu');
    await view.click(create);
    expect(new Set(idsOf(requests())).size).toBe(3);
  },
);

it('shows a dismissed success on reopening without navigating or sending', async () => {
  const reply = deferredResponse();
  const { view, open, requests } = await split(() => reply.promise);
  await start(view, 'menu');
  await view.click(create);
  await dismiss(view, 'menu');
  await act(() => reply.resolve(success()));
  expect(view.host.querySelector<HTMLButtonElement>(create)).toBeNull();
  await start(view, 'field');
  expect(view.text()).toContain('Duplicated as T-49.');
  await view.click(create);
  expect(requests()).toHaveLength(1);
  expect(open).not.toHaveBeenCalled();
});

it('releases a successful request without losing another unanswered ID', async () => {
  const { view, requests } = await split((body) =>
    body['client'] === 'third' ? Promise.resolve(success()) : lost(),
  );
  await start(view, 'field');
  await view.click(create);
  await view.choose('[id$="duplicate-client"]', 'third');
  await view.click(create);
  await start(view, 'menu');
  await view.choose('[id$="duplicate-client"]', 'third');
  await view.click(create);
  await start(view, 'field');
  await view.click(create);
  const bodies = requests();
  expect(bodies).toHaveLength(4);
  expect(new Set(idsOf(bodies)).size).toBe(3);
  expect(bodies[3]).toStrictEqual(bodies[0]);
});
