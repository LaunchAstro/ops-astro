// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2588: the right-hand rail is one fixed list. Agent chat, Notifications,
// Team chat, Clients, My tasks and Task, in that order, on every staff page
// and from the first paint, whether or not a task is open or the Agent can be
// drawn. Task brings back the last task opened, after a close, a move between
// pages and a reload; with none opened yet it says so plainly. Every read
// stays in flight: only the rail is under test.

import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { App } from '../../apps/web/src/App.tsx';
import { SessionStore, type StorageLike } from '../../apps/web/src/session/token.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { granted } from './mp-2-1-support.tsx';

const SESSION = { portal: null, token: 'tok', businessKey: 'alpha', email: 'mia@alpha.local' };
const OPEN = 'ops-astro.task-open.alpha:mia@alpha.local';
const LAST = 'ops-astro.task-last.alpha:mia@alpha.local';
const SIX = ['ai', 'notifs', 'team', 'clients', 'todos', 'task'];

function memory(): StorageLike & { readonly held: Map<string, string> } {
  const held = new Map([['ops-astro.session', JSON.stringify(SESSION)]]);
  return {
    held,
    getItem: (key) => held.get(key) ?? null,
    setItem: (key, value) => {
      held.set(key, value);
    },
    removeItem: (key) => {
      held.delete(key);
    },
  };
}

const pending = (() => new Promise<Response>(() => {})) as typeof globalThis.fetch;

const WIDTH = window.innerWidth;
const live: Mounted[] = [];
afterEach(async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: WIDTH });
  for (const page of live.splice(0)) {
    // eslint-disable-next-line no-await-in-loop
    await page.unmount();
  }
});

async function at(path: string, storage: StorageLike): Promise<Mounted> {
  window.history.replaceState(null, '', path);
  const page = await mount(
    <App
      path={path}
      navigate={() => {}}
      sessions={new SessionStore(storage)}
      gotrueUrl="http://gotrue.test"
      apiOrigin=""
      fetch={pending}
      storage={storage as Storage}
      clientAccess={granted}
    />,
  );
  live.push(page);
  return page;
}

const tabs = (page: Mounted): (string | undefined)[] =>
  page.all('.dock__tab[data-panel]').map((each) => (each as HTMLElement).dataset['panel']);

async function press(page: Mounted, id: string, shiftKey = false): Promise<void> {
  await act(() => {
    page
      .find(`.dock__tab[data-panel="${id}"]`)
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey }));
  });
}

const openIds = (page: Mounted): (string | undefined)[] =>
  page.all('.dpanel').map((each) => (each as HTMLElement).dataset['panelId']);

describe('the right-hand rail is one fixed list', () => {
  it.each(['/tasks/', '/clients', '/settings', '/nowhere/'])(
    'draws the six tabs in order at %s, from the first paint, with no task open',
    async (path) => {
      const page = await at(path, memory());
      expect(tabs(page)).toStrictEqual(SIX);
    },
  );

  it('keeps the same six when a task is open', async () => {
    const storage = memory();
    storage.setItem(OPEN, JSON.stringify({ taskKey: 'TSK-7', door: 'open', tab: null }));
    const page = await at('/tasks/', storage);
    expect(tabs(page)).toStrictEqual(SIX);
    expect(openIds(page)).toContain('task');
  });

  it('names My tasks under one person, with no to-dos or briefcase left', async () => {
    const page = await at('/tasks/', memory());
    const mine = page.find('.dock__tab[data-panel="todos"]');
    expect(mine?.getAttribute('aria-label') ?? mine?.textContent).toContain('My tasks');
    const rail = page.find('.dock__rail');
    expect(rail?.innerHTML).toContain('lucide-user ');
    expect(rail?.innerHTML).not.toContain('lucide-briefcase');
    expect(page.text()).not.toMatch(/to-dos/iu);
  });
});

describe('the Task tab brings back the last task opened', () => {
  it.each([
    ['/task/TSK-7/?tab=team', false],
    ['/task/TSK-70', true],
  ] as const)('at %s the restored TSK-7 panel stays open: %s', async (path, open) => {
    const storage = memory();
    storage.setItem(OPEN, JSON.stringify({ taskKey: 'TSK-7', door: 'open', tab: null }));
    const page = await at(path, storage);
    expect(openIds(page).includes('task')).toBe(open);
  });

  it('says plainly that no task was opened yet', async () => {
    const page = await at('/tasks/', memory());
    await press(page, 'task');
    expect(openIds(page)).toStrictEqual(['task']);
    expect(page.find('[data-task-none]')?.textContent).toContain("You haven't opened a task yet.");
  });

  it('reopens the last task after its panel closed and the page reloaded', async () => {
    const storage = memory();
    storage.setItem(OPEN, JSON.stringify({ taskKey: 'TSK-7', door: 'open', tab: null }));
    const first = await at('/tasks/', storage);
    expect(storage.held.get(LAST)).toContain('TSK-7');
    await act(() => {
      first
        .find('.dpanel[data-panel-id="task"] button[aria-label="Close Task"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(openIds(first)).not.toContain('task');
    expect(storage.held.has(OPEN)).toBe(false);
    await first.unmount();
    live.splice(live.indexOf(first), 1);

    const again = await at('/clients', storage);
    expect(openIds(again)).not.toContain('task');
    await press(again, 'task');
    expect(openIds(again)).toStrictEqual(['task']);
    expect(storage.held.get(OPEN)).toContain('TSK-7');
    expect(again.find('[data-task-none]')).toBeNull();
  });
});

describe('Shift on the Task tab keeps what is open', () => {
  it.each([
    ['with no task opened yet', false],
    ['bringing back the last task', true],
  ])('opens Task beside Clients %s', async (_, kept) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1700 });
    const storage = memory();
    if (kept) storage.setItem(LAST, JSON.stringify({ taskKey: 'TSK-7', door: 'open', tab: null }));
    const page = await at('/tasks/', storage);
    await press(page, 'clients');
    expect(openIds(page)).toStrictEqual(['clients']);
    await press(page, 'task', true);
    expect(openIds(page)).toStrictEqual(['clients', 'task']);
  });
});
