// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #3438: what a person has typed on the task page and not yet stored is still
// there when the page reads the task again, however the reread came about: a
// refused save, another field's save, or a change made in the dock beside it.
// The newest task is drawn round the open edit, nothing is sent because data
// arrived, and a denied read clears what was open for good.

import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { TaskDetailScreen } from '../../apps/web/src/screens/TaskDetail.tsx';
import { json, mount, press, typeInto, unmountAll } from './perspective-support.tsx';
import { NOT_FOUND, task, tick } from './task-page-stub.tsx';

afterEach(async () => {
  await unmountAll();
  vi.unstubAllEnvs();
});

const NAME = '[data-panel-field="name"]';
const NAME_BOX = '#split-panel-field-name';
const NOTE_BOX = 'input[data-time-note-edit]';
const LOG = '[data-time-log]';
const WRITES = ['/task/update', '/time/log', '/time/set_note'];

const entry = {
  id: 'a',
  startedAt: '2026-09-30T01:00:00Z',
  endedAt: '2026-09-30T02:00:00Z',
  minutes: 60,
  note: 'Original note',
  adHoc: false,
  source: 'log',
};

/** A task page server whose first read answers and whose later reads wait for `land`. */
function serving() {
  const stored = { title: 'Original', revision: 4, description: 'Original words' };
  const at = {
    stored,
    sent: [] as { readonly path: string; readonly body: Record<string, unknown> }[],
    update: (): Response => json({ recordId: 'r', revision: 5 }),
    log: (): Promise<Response> => Promise.resolve(json({ recordId: 'e', revision: 1 })),
    waiting: [] as ((response: Response) => void)[],
  };
  let reads = 0;
  const answer = () =>
    json({
      ok: true,
      task: task({ ...stored, time: { entries: [entry], running: null, totalMinutes: 60 } }),
    });
  const respond = (path: string, body: Record<string, unknown>): Response | Promise<Response> => {
    if (path.endsWith('/task/read')) {
      reads += 1;
      if (reads === 1) return answer();
      return new Promise<Response>((resolve) => {
        at.waiting.push(resolve);
      });
    }
    const write = WRITES.find((one) => path.endsWith(one));
    if (write !== undefined) at.sent.push({ path: write, body });
    if (write === '/task/update') return at.update();
    if (write === '/time/log') return at.log();
    if (path.includes('/live')) return new Response(null, { status: 503 });
    if (path.endsWith('/task/execution')) return json({ ok: false });
    if (path.endsWith('/task/queue')) return json({ queue: [], alerts: [], outages: [] });
    return json({ ok: true, persons: [], preferences: {}, items: [], clients: [], tasks: [] });
  };
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (url, init) =>
      Promise.resolve(respond(String(url), JSON.parse(String(init?.body ?? '{}')))),
  });
  /** Every read out so far is answered, with the task as stored now unless told otherwise. */
  const land = async (response: () => Response = answer): Promise<void> => {
    expect(at.waiting, 'the page reads the task again').not.toHaveLength(0);
    await act(() => {
      for (const release of at.waiting.splice(0)) release(response());
    });
    await tick();
  };
  return { ...at, at, client, land };
}

async function opened(layout: 'split' | 'plain') {
  if (layout === 'split') vi.stubEnv('VITE_OPS_TASK_SPLIT', 'true');
  const server = serving();
  const screen = (changes: number) => (
    <TaskDetailScreen
      client={server.client}
      grantKey="alpha:member"
      taskKey={task().key}
      changes={changes}
    />
  );
  const view = await mount(screen(0));
  await tick();
  /** A change made in the dock beside the page. */
  const dockChange = async (count = 1): Promise<void> => {
    await view.render(screen(count));
    await tick();
  };
  const value = (selector: string) => view.host.querySelector<HTMLInputElement>(selector)?.value;
  return { ...server, view, dockChange, value };
}

const unasked = (_response: Response): void => {};
const stale = () => json({ refused: true, code: 'VERSION_STALE', names: [], fixes: [] }, 409);

describe('a rename on the split page', () => {
  it('refused as stale, it reopens on the typed name at the revision read since, sent only by Enter', async () => {
    const page = await opened('split');
    page.at.update = () => {
      Object.assign(page.stored, { title: 'A colleague’s name', revision: 5 });
      return stale();
    };
    await page.view.click(NAME);
    await typeInto(page.view, NAME_BOX, 'The new name');
    await press(page.view, NAME_BOX, 'Enter');
    await tick();
    expect(page.view.find(NAME), 'the page stays drawn while it reads again').not.toBeNull();
    await page.land();
    expect(page.view.find(NAME)?.textContent).toBe('A colleague’s name');
    await page.view.click(NAME);
    expect(page.value(NAME_BOX)).toBe('The new name');
    expect(page.sent, 'the reread sends nothing').toHaveLength(1);
    page.at.update = () => json({ recordId: 'r', revision: 6 });
    await press(page.view, NAME_BOX, 'Enter');
    await tick();
    expect(page.sent.map((one) => one.body['expectedRevision'])).toEqual([4, 5]);
    expect(page.sent[1]?.body['fields']).toEqual({ title: 'The new name' });
  });

  it('left open while the estimate is saved, it keeps its words; Escape drops them and sends nothing', async () => {
    const page = await opened('split');
    await page.view.click(NAME);
    await typeInto(page.view, NAME_BOX, 'Half a na');
    const box = page.view.find(NAME_BOX);
    page.at.update = () => {
      page.stored.revision = 5;
      return json({ recordId: 'r', revision: 5 });
    };
    await page.view.choose('#split-panel-field-estimate', '120');
    await tick();
    expect(page.value(NAME_BOX), 'while the task is read again').toBe('Half a na');
    await page.land();
    expect(page.view.find(NAME_BOX), 'the same box, so its caret stays').toBe(box);
    expect(page.value(NAME_BOX)).toBe('Half a na');
    await press(page.view, NAME_BOX, 'Escape');
    await page.view.click(NAME);
    expect(page.value(NAME_BOX)).toBe('Original');
    expect(page.sent.map((one) => one.body['fields'])).toEqual([{ estimated_minutes: 120 }]);
  });
});

describe('an open rename and a denied read', () => {
  it('a denied read clears it, and a task read later opens Rename on the stored name', async () => {
    const page = await opened('split');
    await page.view.click(NAME);
    await typeInto(page.view, NAME_BOX, 'Words of someone who lost access');
    await page.dockChange(1);
    await page.land(() => json(NOT_FOUND, 404));
    expect(page.view.find(NAME_BOX)).toBeNull();
    expect(page.view.text()).not.toContain('Words of someone');
    await page.dockChange(2);
    await page.land();
    expect(page.view.find(NAME_BOX), 'nothing reopens by itself').toBeNull();
    await page.view.click(NAME);
    expect(page.value(NAME_BOX)).toBe('Original');
  });
});

describe('a change in the dock beside an open edit', () => {
  it('keeps a time note open with its words, selection and focus, and sends nothing', async () => {
    const page = await opened('plain');
    await page.view.click('[data-time-note="a"]');
    await typeInto(page.view, NOTE_BOX, 'Second thoughts');
    const box = page.view.find(NOTE_BOX) as HTMLInputElement;
    box.focus();
    box.setSelectionRange(2, 6);
    await page.dockChange();
    expect(page.view.find(NOTE_BOX), 'while the task is read again').toBe(box);
    await page.land();
    expect(page.view.find(NOTE_BOX)).toBe(box);
    expect([box.value, box.selectionStart, box.selectionEnd]).toEqual(['Second thoughts', 2, 6]);
    expect(document.activeElement).toBe(box);
    expect(page.sent).toEqual([]);
  });

  it('keeps an open description editor, and draws the newer title beside it', async () => {
    const page = await opened('split');
    const edit = page.view.all('button').find((one) => one.textContent === 'Edit description');
    await act(() => (edit as HTMLButtonElement).click());
    const editor = '[contenteditable][aria-label="Description"]';
    await vi.waitFor(() => expect(page.view.find(editor)).not.toBeNull());
    const open = page.view.find(editor);
    Object.assign(page.stored, { title: 'Renamed in the dock', revision: 5 });
    await page.dockChange();
    expect(page.view.find(editor), 'while the task is read again').toBe(open);
    await page.land();
    expect(page.view.find(editor)).toBe(open);
    expect(page.view.find(NAME)?.textContent).toBe('Renamed in the dock');
    expect(page.sent).toEqual([]);
  });
});

describe('a duration typed while another log is out', () => {
  it.each(['plain', 'split'] as const)(
    'on the %s page is still in the box after the log lands and the task is read again',
    async (layout) => {
      const page = await opened(layout);
      let landed = unasked;
      page.at.log = () =>
        new Promise<Response>((resolve) => {
          landed = resolve;
        });
      await typeInto(page.view, LOG, '30m');
      await press(page.view, LOG, 'Enter');
      await typeInto(page.view, LOG, '15m');
      await act(() => landed(json({ recordId: 'e', revision: 1 })));
      await tick();
      expect(page.value(LOG), 'while the task is read again').toBe('15m');
      await page.land();
      expect(page.value(LOG)).toBe('15m');
      expect(page.sent.map((one) => one.body['duration'])).toEqual(['30m']);
    },
  );
});
