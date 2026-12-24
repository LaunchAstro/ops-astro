// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2535: the Projects page's My time tab. It asks `time.mine` for the
// reader's own local week, Monday to Monday in their zone, and draws the
// entries by local day with each day's total and the week's; a task is a link
// to its page, an entry on a task the reader can no longer open says so and
// links nowhere, and a running timer reads as running. The week moves back and
// forward a week at a time. The tab has its own address, `/projects/#mytime`.

import { afterEach, beforeEach, expect, it } from 'vitest';
import { MyTime } from '../../apps/web/src/screens/projects/MyTime.tsx';
import { TABS, tabInAddress } from '../../apps/web/src/screens/projects/tab-address.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { pathTo } from '../../apps/web/src/routes.ts';
import { json, mount, unmountAll } from './perspective-support.tsx';

interface Sent {
  readonly command: string;
  readonly body: Readonly<Record<string, unknown>>;
}

interface Reply {
  readonly body: unknown;
  readonly status: number;
}

/** Wednesday 2 December 2026, 1 pm in Brisbane (UTC+10, no daylight saving). */
const NOW = new Date('2026-12-02T03:00:00.000Z');

const ENTRIES = [
  {
    // Monday 9 am in Brisbane, still Sunday in UTC: the day is the reader's.
    id: 'e-monday-morning',
    startedAt: '2026-11-29T23:00:00.000Z',
    endedAt: '2026-11-30T00:30:00.000Z',
    minutes: 90,
    note: 'drafted the brief',
    source: 'log',
    running: false,
    task: { id: 't-7', key: 'T-7', title: 'Draft the spring newsletter' },
  },
  {
    id: 'e-monday-night',
    startedAt: '2026-11-30T13:30:00.000Z',
    endedAt: '2026-11-30T14:00:00.000Z',
    minutes: 30,
    note: '',
    source: 'timer',
    running: false,
    task: null,
  },
  {
    id: 'e-wednesday',
    startedAt: '2026-12-02T00:00:00.000Z',
    endedAt: null,
    minutes: null,
    note: '',
    source: 'timer',
    running: true,
    task: { id: 't-9', key: 'T-9', title: 'Fix the footer' },
  },
];

const MINE = (entries: readonly unknown[]): Reply => ({
  body: { ok: true, entries, more: false },
  status: 200,
});

/** A server answering each request with the next reply for its command. */
function server(replies: Readonly<Record<string, Reply[]>>) {
  const sent: Sent[] = [];
  const fetch = ((url: string | URL, init?: RequestInit) => {
    const at = String(url);
    const prefix = '/b/alpha/';
    const command = at.slice(at.lastIndexOf(prefix) + prefix.length).replace('/', '.');
    sent.push({
      command,
      body: JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Sent['body'],
    });
    const reply = replies[command]?.shift();
    if (reply === undefined) throw new Error(`no reply left for ${command}`);
    return Promise.resolve(json(reply.body, reply.status));
  }) as unknown as typeof globalThis.fetch;
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  return { client, sent };
}

const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) {
    // eslint-disable-next-line no-await-in-loop -- each turn lets one answer land
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
};

let zone: string | undefined;
beforeEach(() => {
  zone = process.env['TZ'];
  process.env['TZ'] = 'Australia/Brisbane';
});
afterEach(async () => {
  await unmountAll();
  if (zone === undefined) delete process.env['TZ'];
  else process.env['TZ'] = zone;
});

const windowsAsked = (sent: readonly Sent[]) =>
  sent.filter((each) => each.command === 'time.mine').map((each) => each.body);

it('asks for the reader’s own local week, Monday to Monday', async () => {
  const { client, sent } = server({ 'time.mine': [MINE([])] });
  await mount(<MyTime client={client} grantKey="alpha:ada" now={() => NOW} navigate={() => {}} />);
  await settled();
  expect(windowsAsked(sent)).toStrictEqual([
    { since: '2026-11-29T14:00:00.000Z', until: '2026-12-06T14:00:00.000Z' },
  ]);
});

it('draws the entries by local day with day and week totals, links and a running timer', async () => {
  const { client } = server({ 'time.mine': [MINE(ENTRIES)] });
  const view = await mount(
    <MyTime client={client} grantKey="alpha:ada" now={() => NOW} navigate={() => {}} />,
  );
  await settled();
  const days = view.all('[data-my-time-day]');
  expect(days.map((day) => (day as HTMLElement).dataset['myTimeDay'])).toStrictEqual([
    '2026-11-30',
    '2026-12-02',
  ]);
  const [monday, wednesday] = days;
  expect(monday?.querySelector('[data-day-total]')?.textContent).toBe('2h');
  expect(monday?.querySelectorAll('[data-my-time-entry]')).toHaveLength(2);
  // The task is a link to its page, by key.
  const link = monday?.querySelector('[data-my-time-entry="e-monday-morning"] a');
  expect(link?.getAttribute('href')).toBe(pathTo('agency:task-detail', { key: 'T-7' }));
  expect(link?.textContent).toContain('Draft the spring newsletter');
  expect(monday?.textContent).toContain('1h 30m');
  expect(monday?.textContent).toContain('drafted the brief');
  // A task the reader can no longer open: said, and linked nowhere.
  const lost = monday?.querySelector('[data-my-time-entry="e-monday-night"]');
  expect(lost?.textContent).toContain('A task you can no longer open');
  expect(lost?.querySelector('a')).toBeNull();
  // The running timer reads as running, and adds nothing to a total yet.
  const runningEntry = wednesday?.querySelector('[data-my-time-entry="e-wednesday"]');
  expect(runningEntry?.textContent).toContain('Running');
  expect(runningEntry?.textContent).toContain('Fix the footer');
  expect(view.find('[data-week-total]')?.textContent).toBe('2h');
});

it('moves back a week and forward again, asking for each week', async () => {
  const { client, sent } = server({
    'time.mine': [MINE(ENTRIES), MINE([]), MINE(ENTRIES)],
  });
  const view = await mount(
    <MyTime client={client} grantKey="alpha:ada" now={() => NOW} navigate={() => {}} />,
  );
  await settled();
  await view.click('[data-act="previous-week"]');
  await settled();
  expect(view.text()).toContain('No time in this week.');
  expect(view.text()).not.toContain('Draft the spring newsletter');
  await view.click('[data-act="next-week"]');
  await settled();
  expect(windowsAsked(sent)).toStrictEqual([
    { since: '2026-11-29T14:00:00.000Z', until: '2026-12-06T14:00:00.000Z' },
    { since: '2026-11-22T14:00:00.000Z', until: '2026-11-29T14:00:00.000Z' },
    { since: '2026-11-29T14:00:00.000Z', until: '2026-12-06T14:00:00.000Z' },
  ]);
  expect(view.text()).toContain('Draft the spring newsletter');
});

it('opens a task through the application’s own navigation', async () => {
  const { client } = server({ 'time.mine': [MINE(ENTRIES)] });
  const opened: string[] = [];
  const view = await mount(
    <MyTime
      client={client}
      grantKey="alpha:ada"
      now={() => NOW}
      navigate={(path) => opened.push(path)}
    />,
  );
  await settled();
  await view.click('[data-my-time-entry="e-wednesday"] a');
  expect(opened).toStrictEqual([pathTo('agency:task-detail', { key: 'T-9' })]);
});

it('shows a reader the server refuses its words and no entry', async () => {
  const { client } = server({
    'time.mine': [
      {
        body: {
          refused: true,
          code: 'SCOPE_NOT_GRANTED',
          names: [],
          fixes: ['no live grant covers it', 'ask a holder who may delegate'],
        },
        status: 403,
      },
    ],
  });
  const view = await mount(
    <MyTime client={client} grantKey="alpha:nobody" now={() => NOW} navigate={() => {}} />,
  );
  await settled();
  expect(view.find('[data-outcome="denied"]')).not.toBeNull();
  expect(view.find('[data-my-time-entry]')).toBeNull();
});

it('has its own tab and address on the Projects page', () => {
  expect(TABS.map((tab) => tab.id)).toContain('mytime');
  expect(TABS.find((tab) => tab.id === 'mytime')).toStrictEqual({
    id: 'mytime',
    label: 'My time',
    href: `${pathTo('agency:projects-board')}#mytime`,
  });
  expect(tabInAddress('/projects/#mytime')).toBe('mytime');
  expect(tabInAddress('/projects/#deleted')).toBe('deleted');
});

const santiagoNoon = () => new Date('2026-09-06T12:00:00-03:00');

it('requests adjacent weeks and counts early Monday once after Santiago skips midnight', async () => {
  process.env['TZ'] = 'America/Santiago';
  const current = { since: '2026-08-31T04:00:00.000Z', until: '2026-09-07T03:00:00.000Z' };
  const early = {
    ...ENTRIES[0],
    startedAt: '2026-08-31T04:30:00.000Z',
    endedAt: '2026-08-31T06:00:00.000Z',
  };
  const sunday = {
    ...ENTRIES[1],
    startedAt: '2026-09-07T02:30:00.000Z',
    endedAt: current.until,
  };
  const reply = MINE([early, sunday]);
  const { client, sent } = server({
    'time.mine': [reply, MINE([]), reply, MINE([])],
  });
  const view = await mount(
    <MyTime client={client} grantKey="alpha:ada" now={santiagoNoon} navigate={() => {}} />,
  );
  await settled();
  expect(view.all('[data-my-time-entry="e-monday-morning"]')).toHaveLength(1);
  const total = (day: string) =>
    view.find(`[data-my-time-day="${day}"] [data-day-total]`)?.textContent;
  expect(total('2026-08-31')).toBe('1h 30m');
  expect(total('2026-09-06')).toBe('30m');
  expect(view.find('[data-week-total]')?.textContent).toBe('2h');
  await view.click('[data-act="previous-week"]');
  await settled();
  await view.click('[data-act="next-week"]');
  await settled();
  await view.click('[data-act="next-week"]');
  await settled();
  expect(windowsAsked(sent)).toStrictEqual([
    current,
    { since: '2026-08-24T04:00:00.000Z', until: current.since },
    current,
    { since: current.until, until: '2026-09-14T03:00:00.000Z' },
  ]);
});
