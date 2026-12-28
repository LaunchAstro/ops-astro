// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The Work log as a tab of the Projects page and as a dock panel: when it
// reads, what a row opens, which zone groups the days, and which address holds
// its search. A shown tab re-reads on the rollup floor, one run at a time, and
// each page has twenty seconds; a hidden tab sends nothing.

import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { Projects } from '../../apps/web/src/screens/Projects.tsx';
import { mount } from '../surfaces/mount.tsx';
import {
  BOX,
  FIRST,
  MORE,
  SECOND,
  TAB,
  befores,
  drawn,
  event,
  held,
  json,
  ledger,
  onTheFloor,
  opened,
  openLog,
  openWorkLog,
  page,
  pinZone,
  projects,
  refused,
  server,
  settle,
  tick,
  zone,
} from './work-log-stand-in.tsx';

type View = Awaited<ReturnType<typeof mount>>;
const selected = (view: View) =>
  view.find('[role="tab"][aria-selected="true"]')?.textContent ?? null;
const box = (view: View) => (view.find('input[type="search"]') as HTMLInputElement).value;

describe('the tab', () => {
  pinZone();

  it('is drawn beside the Board, and reads only once it is opened', async () => {
    const api = server([{ body: FIRST }]);
    const view = await mount(projects(api.fetch));
    await tick();
    const tabs = view.all(TAB).map((tab) => tab.textContent);
    expect(tabs).toEqual(['Board', 'Work log', 'Deleted', 'My time']);
    expect(selected(view)).toBe('Board');
    expect(api.asked).toHaveLength(0);
    expect(drawn(view)).toEqual([]);
    await openWorkLog(view);
    expect(api.asked).toEqual([{ timeZone: zone, before: null }]);
    expect(selected(view)).toBe('Work log');
    expect(drawn(view)).toEqual(['e1', 'e2']);
    expect(window.location.hash).toBe('#worklog');
  });

  it('is opened by its own address, #worklog', async () => {
    window.history.replaceState(null, '', '/projects/#worklog');
    const api = server([{ body: FIRST }]);
    const view = await mount(projects(api.fetch));
    await tick();
    expect(selected(view)).toBe('Work log');
    expect(api.asked).toHaveLength(1);
    expect(drawn(view)).toEqual(['e1', 'e2']);
  });

  it('keeps what it drew behind the Board, and reads nothing again', async () => {
    const { api, view } = await openLog([{ body: FIRST }]);
    await view.click(`${TAB}:nth-child(1)`);
    await openWorkLog(view);
    expect(api.asked).toHaveLength(1);
    expect(drawn(view)).toEqual(['e1', 'e2']);
    expect(window.location.hash).toBe('#worklog');
  });

  it('opens a row’s task at the task’s own address', async () => {
    const { view } = await openLog([{ body: FIRST }]);
    await view.click('[data-event="e2"] .act__text');
    expect(opened).toEqual(['/task/OPS-2']);
    expect(view.find('[data-event="e1"] a')?.getAttribute('href')).toBe('/task/OPS-1');
  });
});

describe('the zone and a refusal', () => {
  pinZone();

  it('falls back to UTC for a zone the server does not know, and draws the days in it', async () => {
    const { api, view } = await openLog([
      { body: refused('FIELD_VALUE_INVALID', ['timeZone']), status: 400 },
      { body: FIRST },
      { body: SECOND },
    ]);
    expect(api.asked.map((body) => body['timeZone'])).toEqual([zone, 'UTC']);
    expect(drawn(view)).toEqual(['e1', 'e2']);
    expect(view.find('[data-event="e1"] .act__t')?.textContent).toBe('02:00');
    await view.click(MORE);
    await tick();
    expect(api.asked[2]).toEqual({ timeZone: 'UTC', before: '2026-09-22' });
  });

  it('draws any other refusal as one, with no rows and no second try', async () => {
    const { api, view } = await openLog([{ body: refused('NOT_FOUND', ['task']), status: 404 }]);
    expect(api.asked).toHaveLength(1);
    expect(drawn(view)).toEqual([]);
    expect(view.text()).toContain("You don't have access to see the work log.");
  });
});

const panel = async (behind: string, address: string) => {
  window.history.replaceState(null, '', behind);
  const { asked, client } = ledger(() => ({ body: FIRST }));
  const view = await mount(
    <Projects
      client={client}
      grantKey="alpha:owner"
      navigate={() => {}}
      address={address}
      inPanel
    />,
  );
  await tick();
  return { asked, view };
};

describe('in a dock panel', () => {
  pinZone();

  it('neither reads nor rewrites the search of the page behind it', async () => {
    const { asked, view } = await panel('/clients/?q=main-search', '/projects/#worklog');
    expect(asked[0]).toEqual({ timeZone: zone, before: null });
    expect(box(view)).toBe('');
    await view.type(BOX, 'panel-search');
    await tick();
    expect(window.location.pathname).toBe('/clients/');
    expect(window.location.search).toBe('?q=main-search');
    expect(asked[1]).toMatchObject({ query: 'panel search' });
  });

  it('opens searched when its own address carries q', async () => {
    const { asked, view } = await panel('/clients/', '/projects/?q=hinge#worklog');
    expect(box(view)).toBe('hinge');
    expect(asked[0]).toMatchObject({ query: 'hinge' });
  });
});

it('undo pressed on the Work log leaves the hidden board and the Work log address alone', async () => {
  window.history.replaceState(null, '', '/projects/');
  const task = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    key: 'TSK-1',
    title: 'A task',
    state: null,
    assignee: null,
    due: null,
    completedAt: null,
    revision: 1,
    rank: { number: null, calc: 'unranked' },
    stage: null,
    statePosition: 1,
    awaitingDecision: false,
    estimateMinutes: null,
    actualMinutes: 0,
    pageLink: null,
  };
  const all = { tasks: [task], viewer: null, persons: [], inbox: [], owed: 0, days: [] };
  const fetch: typeof globalThis.fetch = (input) =>
    Promise.resolve(
      String(input).includes('/live')
        ? new Response(null, { status: 503 })
        : json({ ...all, earlier: false, preferences: {} }),
    );
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  const view = await mount(<Projects client={client} grantKey="alpha:ada" navigate={() => {}} />);
  await tick();
  await view.click('th[data-key="name"] button');
  expect(window.location.search).toContain('name');
  await view.click('#projects-tab-worklog');
  expect(window.location.hash).toBe('#worklog');
  await act(() => {
    const undo = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true });
    document.dispatchEvent(undo);
  });
  expect(window.location.hash).toBe('#worklog');
  window.history.replaceState(null, '', '/projects/');
  window.sessionStorage.clear();
});

const show = async (state: DocumentVisibilityState): Promise<void> => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await settle();
};
/** Seven pages, one day each, the newest first; each page but the last has earlier days. */
const days = Array.from({ length: 7 }, (_, at) => `2026-09-${String(28 - at)}`);
const seven = days.map((day, at) =>
  page([{ day, events: [event(`p${String(at)}`, `${day}T02:00:00Z`, 'OPS-1', 'Task')] }], at < 6),
);
/** Those pages, each answered `clock.delay` ms after it is asked. */
const slow = (clock: { delay: number }) =>
  ledger(({ before }) => {
    const body = seven[before === null ? 0 : days.indexOf(String(before)) + 1];
    return new Promise((resolve) => {
      setTimeout(() => {
        resolve(json(body));
      }, clock.delay);
    });
  });

describe('the floor, on a slow ledger', () => {
  onTheFloor();

  it('lands a seven-page window whole at nineteen seconds a page, past four ticks', async () => {
    const clock = { delay: 0 };
    const api = slow(clock);
    const view = await mount(projects(api.fetch));
    await settle();
    for (let at = 1; at < 7; at += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each page continues from the one before it
      await view.click(MORE);
      // oxlint-disable-next-line no-await-in-loop -- each page continues from the one before it
      await settle();
    }
    const whole = ['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
    expect(drawn(view)).toEqual(whole);
    clock.delay = 19_000;
    const from = api.asked.length;
    await settle(30_000 + 7 * 19_000);
    expect(befores(api).slice(from, from + 7)).toEqual([null, ...days.slice(0, 6)]);
    expect(drawn(view)).toEqual(whole);
    expect(view.find('[data-outcome="unavailable"]')).toBeNull();
  });

  it('fails as unavailable when a page takes longer than twenty seconds', async () => {
    const view = await mount(projects(slow({ delay: 25_000 }).fetch));
    await settle(20_000);
    expect(drawn(view)).toEqual([]);
    expect(view.find('[data-outcome="unavailable"]')).not.toBeNull();
  });
});

describe('the floor, in a hidden tab', () => {
  onTheFloor();

  it('sends no further page once the tab is hidden, and starts over when it is shown', async () => {
    const refresh = held();
    const api = ledger(({ before }, nth) =>
      nth === 3 ? refresh.response : { body: before === null ? FIRST : SECOND },
    );
    const view = await mount(projects(api.fetch));
    await settle();
    await view.click(MORE);
    await settle();
    expect(drawn(view)).toEqual(['e1', 'e2', 'e3']);
    await settle(30_000);
    expect(befores(api)).toEqual([null, '2026-09-22', null]);
    await show('hidden');
    refresh.release(FIRST);
    await settle(120_000);
    expect(befores(api)).toEqual([null, '2026-09-22', null]);
    await show('visible');
    expect(befores(api)).toEqual([null, '2026-09-22', null, null, '2026-09-22']);
    expect(drawn(view)).toEqual(['e1', 'e2', 'e3']);
  });

  it('reads nothing in a tab that is hidden from the start, until it is shown', async () => {
    await show('hidden');
    const api = slow({ delay: 0 });
    const view = await mount(projects(api.fetch));
    await settle(120_000);
    expect(api.asked).toEqual([]);
    await show('visible');
    expect(befores(api)).toEqual([null]);
    expect(drawn(view)).toEqual(['p0']);
  });
});
