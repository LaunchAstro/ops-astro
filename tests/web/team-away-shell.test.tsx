// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { beforeAll, expect, it, vi } from 'vitest';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { DIRECT, GROUP } from '../surfaces/team-chat-stand-in.ts';
import { store } from './draft-support.tsx';
import { denied, directory, operations, tab } from './team-away-shell.tsx';

const page = '.chat-main .chat-composer textarea';
const dock = '.dpanel[data-panel-id="team"]';
const direct = `${dock} input[aria-label="Message Bo"]`;
const reply = '.chat-thread textarea';
const openTeam = '.dock__tab[data-panel="team"]';
const later = 'More words while waiting';

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
});

function field(view: Mounted, selector: string) {
  return view.host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
}

async function open(room = GROUP) {
  const api = operations();
  const storage = store();
  const app = tab(storage);
  const view = await mount(app(api.fetch, room));
  const editor = field(view, page);
  expect(editor).toHaveProperty('value', '');
  await view.type(page, 'Page only');
  await view.click(openTeam);
  expect(field(view, page)).toBe(editor);
  expect(view.host.querySelector(dock)?.textContent).toContain('words m2');
  const message = field(view, direct);
  await view.type(direct, 'Dock only');
  expect(editor).toHaveProperty('value', 'Page only');
  expect(message).toHaveProperty('value', 'Dock only');
  return { view, app, storage, api, editor, message };
}

type Scene = Awaited<ReturnType<typeof open>>;

function snapshot({ view, editor, message, api }: Scene) {
  const current = field(view, page);
  const panel = field(view, direct);
  return {
    ...api.counts,
    saves: api.saves.length,
    writes: api.writes.length,
    pageSame: current === editor,
    pageText: current?.value ?? null,
    dockSame: panel === message,
    dockText: panel?.value ?? null,
    pageBusy: current?.closest('.readstate')?.getAttribute('aria-busy') === 'true',
    outages: view.all('[data-outcome="unavailable"]').length,
    denials: view.all('[data-refusal="SCOPE_NOT_GRANTED"]').length,
  };
}

async function save(scene: Scene) {
  const { view, api } = scene;
  const before = { ...api.counts };
  expect(before.lists).toBe(1);
  expect(before.group).toBeGreaterThan(0);
  expect(before.direct).toBeGreaterThan(0);
  await view.click(`${dock} .tmc__set`);
  await view.type(`${dock} input[name="reason"]`, 'Lunch');
  await view.click(`${dock} .tmc__me button[type="submit"]`);
  expect(api.saves).toEqual([{ state: 'away', reason: 'Lunch' }]);
  const directoryReads = before.directory + (api.state.refuseSave ? 0 : 1);
  expect(api.counts).toEqual({ ...before, directory: directoryReads });
  expect(api.writes).toEqual([]);
  expect(snapshot(scene)).toMatchObject({ pageSame: true, pageText: 'Page only' });
  await view.type(page, later);
  return { ...api.counts };
}

it('keeps the group draft through a delayed Away refresh, outage and recovery', async ({
  task,
}) => {
  const scene = await open();
  const { view, api } = scene;
  expect(view.find('.chat-main')?.textContent).toContain('words g1');
  const initial = snapshot(scene);
  const reads = await save(scene);
  const pending = snapshot(scene);
  await api.release(new Response(null, { status: 503 }));
  const outage = snapshot(scene);
  Object.assign(task.meta, { initial, pending, outage });
  expect(view.host.querySelector(dock)?.textContent).toContain('The team could not be read.');
  expect(outage.denials).toBe(0);
  expect(outage.outages).toBeGreaterThan(0);
  expect(api.counts).toEqual(reads);
  // One deliberate recovery verifies that the words survive beyond the error banner.
  await view.click(`${dock} [data-outcome="unavailable"] button`);
  const recovered = snapshot(scene);
  Object.assign(task.meta, { recovered });
  expect(view.host.querySelector(dock)?.textContent).toContain('You are away: Lunch');
  expect(api.saves).toHaveLength(1);
  expect(api.writes).toEqual([]);
  expect(api.counts.directory).toBe(reads.directory + 1);
  const kept = { pageSame: true, pageText: later };
  expect({ pending, outage, recovered }).toMatchObject({
    pending: kept,
    outage: kept,
    recovered: kept,
  });
  expect(api.counts).toEqual({ ...reads, directory: reads.directory + 1 });
});

it('keeps independent drafts for the same direct chat when Away succeeds', async ({ task }) => {
  const scene = await open(DIRECT);
  const { api, view } = scene;
  expect(view.find('.chat-main')?.textContent).toContain('words m2');
  const reads = await save(scene);
  const pending = snapshot(scene);
  expect(pending).toMatchObject({ pageBusy: true, dockSame: true, dockText: 'Dock only' });
  await view.type(direct, 'New dock words');
  expect(snapshot(scene)).toMatchObject({ pageSame: true, pageText: later, directory: 2 });
  await api.release(directory(true));
  const ready = snapshot(scene);
  Object.assign(task.meta, { pending, ready });
  expect(view.host.querySelector(dock)?.textContent).toContain('You are away: Lunch');
  expect(ready).toMatchObject({ pageBusy: false, pageSame: true, pageText: later, writes: 0 });
  expect(ready).toMatchObject({ dockSame: true, dockText: 'New dock words' });
  expect(api.counts).toEqual(reads);
});

it('keeps both drafts and does not refresh when the Away write is refused', async ({ task }) => {
  const scene = await open();
  scene.api.state.refuseSave = true;
  const reads = await save(scene);
  const refused = snapshot(scene);
  Object.assign(task.meta, { refused });
  expect(scene.view.find(`${dock} [role="alert"]`)).not.toBeNull();
  expect(refused).toMatchObject({
    pageSame: true,
    pageText: later,
    dockSame: true,
    dockText: 'Dock only',
    writes: 0,
  });
  expect(scene.api.counts).toEqual(reads);
});

it('withdraws every view served by a refused directory without exposing the drafts', async ({
  task,
}) => {
  const scene = await open();
  const { api, view } = scene;
  const reads = await save(scene);
  const pending = snapshot(scene);
  await api.release(denied());
  const refused = snapshot(scene);
  Object.assign(task.meta, { pending, refused });
  expect(view.find(`${dock} [data-refusal="SCOPE_NOT_GRANTED"]`)).not.toBeNull();
  expect(view.host.querySelector(dock)?.textContent).not.toContain('words m2');
  expect(refused).toMatchObject({ dockText: null, outages: 0, writes: 0 });
  expect(pending).toMatchObject({ directory: 2, pageBusy: true, pageSame: true, pageText: later });
  expect(pending).toMatchObject({ dockSame: true, dockText: 'Dock only' });
  expect(refused.pageText).toBeNull();
  expect(view.find('main [data-refusal="SCOPE_NOT_GRANTED"]')).not.toBeNull();
  expect(view.find('.chat-rail')).toBeNull();
  expect(view.text()).not.toContain('words g1');
  expect(view.text()).not.toContain('Bo Reyes');
  expect(api.counts).toEqual(reads);
});

it('does not restore a refused page from the previous client in the same App', async ({ task }) => {
  const scene = await open();
  const { app, api, view } = scene;
  await save(scene);
  const next = operations();
  next.state.refuseDirectory = true;
  await view.render(app(next.fetch));
  const refusal = 'main [data-refusal="SCOPE_NOT_GRANTED"]';
  expect(view.host.querySelector(refusal)).not.toBeNull();
  const before = snapshot(scene);
  await api.release(directory(true));
  const after = snapshot(scene);
  Object.assign(task.meta, { before, after, nextReads: next.counts });
  expect(view.host.querySelector(refusal)).not.toBeNull();
  expect(view.find('.chat-page')).toBeNull();
  expect(view.find('main')?.textContent).not.toContain('words g1');
  expect([...api.writes, ...next.writes, ...next.saves]).toEqual([]);
});

it('ignores the old directory after another reader takes the tab', async ({ task }) => {
  const scene = await open();
  const { api, storage, view } = scene;
  await save(scene);
  const next = operations('New Reader');
  const changed = tab(storage, 'next@example.test');
  await view.render(changed(next.fetch));
  await view.click(openTeam);
  expect(field(view, page)).toHaveProperty('value', '');
  expect(field(view, direct)).toHaveProperty('value', '');
  await view.type(page, 'New page');
  await view.type(direct, 'New dock');
  const reads = { ...next.counts };
  await api.release(directory(true));
  Object.assign(task.meta, { oldReads: api.counts, nextReads: next.counts });
  expect(view.text()).not.toContain('Lunch');
  expect(view.text()).not.toContain('Ana Bell');
  expect(field(view, page)).toHaveProperty('value', 'New page');
  expect(field(view, direct)).toHaveProperty('value', 'New dock');
  expect(next.counts).toEqual(reads);
  expect([...api.writes, ...next.writes, ...next.saves]).toEqual([]);
});

it('opens a read thread without another read and sends exactly one reply to its parent', async ({
  task,
}) => {
  const scene = await open();
  const { api, view, app } = scene;
  const before = { ...api.counts };
  await view.render(app(api.fetch, GROUP, '&thread=g1'));
  const words = '@Bo Reyes thread only';
  await view.type(reply, '@Bo');
  await view.click('.chat-thread [role="option"]');
  await view.type(reply, words);
  expect(api.counts).toEqual(before);
  const reads = await save(scene);
  await api.release(directory(true));
  expect(field(view, reply)).toHaveProperty('value', words);
  expect(field(view, page)).toHaveProperty('value', later);
  expect(api.counts).toEqual(reads);
  expect(api.writes).toEqual([]);
  await view.click('.chat-thread .chat-composer button[type="submit"]');
  await view.type(reply, 'Second reply');
  expect(field(view, reply)).toHaveProperty('value', 'Second reply');
  Object.assign(task.meta, { before, sent: snapshot(scene) });
  expect(api.writes).toMatchObject([
    {
      path: '/chat/send_group',
      body: { conversationId: GROUP, parentId: 'g1', body: words, mentions: ['p-bo'] },
    },
  ]);
  expect(api.counts).toEqual(reads);
});

it('keeps a picked mention, its thread and the separate dock editor through an outage', async () => {
  const scene = await open();
  const { api, view, app, message } = scene;
  await view.render(app(api.fetch, GROUP, '&thread=g1'));
  const thread = field(view, reply);
  await view.type(reply, '@Bo');
  await view.click('.chat-thread [role="option"]');
  await view.type(reply, '@Bo Reyes draft');
  const reads = await save(scene);
  await api.release(new Response(null, { status: 503 }));
  const neutral = `${dock} input[aria-label="Message Teammate"]`;
  expect(field(view, neutral)).toBe(message);
  expect(message).toHaveProperty('value', 'Dock only');
  expect(view.find(`${dock} .tmc__me`)).toBeNull();
  expect(view.find(`${dock} .tmc__start`)).toBeNull();
  expect(view.find('main [data-outcome="unavailable"]')?.textContent).toContain(
    'The team could not be read.',
  );
  expect(field(view, reply)).toBe(thread);
  expect(thread).toHaveProperty('value', '@Bo Reyes draft');
  const body = '@Bo Reyes draft continued';
  await view.type(reply, body);
  await view.type(neutral, 'Still typing');
  expect(api.counts).toEqual(reads);
  await view.click(`${dock} [data-outcome="unavailable"] button`);
  expect(field(view, direct)).toBe(message);
  expect(message).toHaveProperty('value', 'Still typing');
  expect(field(view, reply)).toBe(thread);
  expect(thread).toHaveProperty('value', body);
  expect(field(view, page)).toHaveProperty('value', later);
  expect(api.writes).toEqual([]);
  await view.click('.chat-thread .chat-composer button[type="submit"]');
  expect(api.writes).toMatchObject([
    {
      path: '/chat/send_group',
      body: { conversationId: GROUP, parentId: 'g1', body, mentions: ['p-bo'] },
    },
  ]);
  expect(api.counts).toEqual({ ...reads, directory: reads.directory + 1 });
});
