// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The Work log's window: every day loaded, read as one. `Load earlier days`
// adds a page of whole days below the last one drawn, one page at a time. A
// refresh reads every loaded day again, so a refusal or an outage on any page
// withdraws them all. The last cases hold the window's own rules, without React.

import { act } from 'react';
import { expect, it } from 'vitest';
import type { TaskLedgerResult } from '../../packages/core-wire/src/index.ts';
import {
  extend,
  joins,
  readWindow,
  type LedgerRead,
} from '../../apps/web/src/screens/projects/work-log-window.ts';
import { mount } from '../surfaces/mount.tsx';
import {
  FIRST,
  MORE,
  REVOKED,
  SECOND,
  SECOND_OF_THREE,
  THIRD,
  befores,
  denied,
  drawn,
  event,
  held,
  json,
  ledger,
  more,
  onTheFloor,
  page,
  pinZone,
  projects,
  refused,
  server,
  settle,
  zone,
} from './work-log-stand-in.tsx';

pinZone();
onTheFloor();

it('Load earlier days asks for the days before the last one drawn, press after press, and adds them below', async () => {
  const api = server([{ body: FIRST }, { body: SECOND_OF_THREE }, { body: THIRD }]);
  const view = await mount(projects(api.fetch));
  await settle();
  await view.click(MORE);
  await settle();
  expect(drawn(view)).toEqual(['e1', 'e2', 'e3']);
  await view.click(MORE);
  await settle();
  expect(drawn(view)).toEqual(['e1', 'e2', 'e3', 'e4']);
  expect(api.asked).toEqual([
    { timeZone: zone, before: null },
    { timeZone: zone, before: '2026-09-22' },
    { timeZone: zone, before: '2026-09-15' },
  ]);
  expect(more(view)).toBeNull();
});

it.each([
  ['refused', REVOKED, 'denied'],
  ['unavailable', { body: {}, status: 503 }, 'unavailable'],
])('an earlier page %s withdraws every drawn day', async (_, answer, outcome) => {
  const view = await mount(projects(server([{ body: FIRST }, answer]).fetch));
  await settle();
  expect(drawn(view)).toEqual(['e1', 'e2']);
  await view.click(MORE);
  await settle();
  expect(drawn(view)).toEqual([]);
  expect(view.find(`[data-outcome="${outcome}"]`)).not.toBeNull();
});

it.each([
  ['at once', 0, [null, '2026-09-22']],
  ['after a refresh', 30_000, [null, '2026-09-22', null]],
])(
  'Load earlier days pressed again %s, its page still on its way, asks once',
  async (_, wait, asked) => {
    const earlier = held();
    const api = ledger(({ before }) => (before === null ? { body: FIRST } : earlier.response));
    const view = await mount(projects(api.fetch));
    await settle();
    await view.click(MORE);
    expect(more(view)?.hasAttribute('disabled')).toBe(true);
    if (wait > 0) await settle(wait);
    expect(more(view)?.hasAttribute('disabled')).toBe(true);
    await view.click(MORE);
    earlier.release(SECOND);
    await settle();
    expect(drawn(view)).toEqual(['e1', 'e2', 'e3']);
    expect(befores(api)).toEqual(asked);
  },
);

it('a refresh that succeeds after the earlier page was refused draws nothing', async () => {
  const refresh = held();
  const earlier = held();
  const api = server([{ body: FIRST }, earlier.response, refresh.response]);
  const view = await mount(projects(api.fetch));
  await settle();
  await view.click(MORE);
  await settle(30_000);
  expect(befores(api)).toEqual([null, '2026-09-22', null]);
  earlier.release(REVOKED.body);
  await settle();
  refresh.release(FIRST);
  await settle();
  expect(drawn(view)).toEqual([]);
  expect(denied(view)).not.toBeNull();
});

it('an earlier page that lands during a refresh is kept, and the next refresh covers it', async () => {
  const earlier = held();
  const refresh = held();
  const again = [{ body: FIRST }, { body: SECOND_OF_THREE }];
  const api = server([{ body: FIRST }, earlier.response, refresh.response, ...again]);
  const view = await mount(projects(api.fetch));
  await settle();
  await view.click(MORE);
  await settle(30_000);
  earlier.release(SECOND_OF_THREE);
  await settle();
  expect(drawn(view)).toEqual(['e1', 'e2', 'e3']);
  refresh.release(FIRST);
  await settle();
  expect(befores(api)).toEqual([null, '2026-09-22', null, null, '2026-09-22']);
  expect(drawn(view)).toEqual(['e1', 'e2', 'e3']);
  expect(more(view)).not.toBeNull();
});

it.each([
  ['refused', REVOKED],
  ['unavailable', { body: {}, status: 503 }],
  ['unreadable', { body: {} }],
])('a refresh %s after an earlier page joined withdraws every day', async (_, failure) => {
  const [earlier, next] = [held(), held()];
  let fail!: () => void;
  const refresh = new Promise<Response>((resolve) => {
    fail = () => {
      resolve(json(failure.body, 'status' in failure ? failure.status : 200));
    };
  });
  const api = server([{ body: FIRST }, earlier.response, refresh, next.response]);
  const view = await mount(projects(api.fetch));
  await settle();
  await view.click(MORE);
  await settle(30_000);
  earlier.release(SECOND);
  await settle();
  expect(drawn(view)).toEqual(['e1', 'e2', 'e3']);
  fail();
  await settle();
  expect(befores(api)).toEqual([null, '2026-09-22', null, null]);
  expect(drawn(view)).toEqual([]);
});

it('an earlier page that never answers holds back no refresh, so a revoke still withdraws', async () => {
  const api = server([{ body: FIRST }, held().response, { body: FIRST }, REVOKED]);
  const view = await mount(projects(api.fetch));
  await settle();
  await view.click(MORE);
  await settle(30_000);
  expect(befores(api)).toEqual([null, '2026-09-22', null]);
  expect(drawn(view)).toEqual(['e1', 'e2']);
  await settle(30_000);
  expect(befores(api)).toEqual([null, '2026-09-22', null, null]);
  expect(drawn(view)).toEqual([]);
  expect(denied(view)).not.toBeNull();
});

it('loading another day during a refresh never sends the page it is reading again', async () => {
  const pending = held();
  const api = ledger(({ before }, nth) => {
    if (before === null) return { body: FIRST };
    if (before === '2026-09-15') return { body: THIRD };
    return nth === 2 ? { body: SECOND_OF_THREE } : pending.response;
  });
  const view = await mount(projects(api.fetch));
  await settle();
  await view.click(MORE);
  await settle();
  expect(drawn(view)).toEqual(['e1', 'e2', 'e3']);
  await settle(30_000);
  expect(befores(api)).toEqual([null, '2026-09-22', null, '2026-09-22']);
  await view.click(MORE);
  await settle();
  expect(drawn(view)).toEqual(['e1', 'e2', 'e3', 'e4']);
  expect(befores(api).slice(4)).toEqual(['2026-09-15']);
});

it.each([
  [
    'a refresh of every loaded day keeps days that did not change',
    { body: SECOND },
    ['e1', 'e2', 'e3'],
    null,
  ],
  [
    'a refresh of every loaded day drops those of a deleted task',
    { body: page([], false) },
    ['e1', 'e2'],
    null,
  ],
  ['a refresh refused on one day withdraws all, reading no further', REVOKED, [], 'denied'],
])('%s', async (_, second, ids, outcome) => {
  const loaded = outcome === null ? [SECOND] : [SECOND_OF_THREE, THIRD];
  const answers = [FIRST, ...loaded, FIRST].map((body) => ({ body }));
  const api = server([...answers, second]);
  const view = await mount(projects(api.fetch));
  await settle();
  await view.click(MORE);
  await settle();
  if (loaded.length === 2) await view.click(MORE);
  await settle();
  expect(drawn(view)).toEqual(['e1', 'e2', 'e3', 'e4'].slice(0, 2 + loaded.length));
  expect(view.text()).toContain('Oil the hinge');
  expect(more(view)).toBeNull();
  await settle(30_000);
  expect(befores(api).slice(1 + loaded.length)).toEqual([null, '2026-09-22']);
  expect(drawn(view)).toEqual(ids);
  expect(view.text().includes('Oil the hinge')).toBe(ids.length === 3);
  expect(more(view)).toBeNull();
  expect(denied(view) === null).toBe(outcome === null);
});

it.each([
  ['as it comes back online', 0],
  ['on the floor for ninety seconds, and back online', 90_000],
])('a refresh takes private history off once its grant is revoked, %s', async (_, wait) => {
  const secret = event('p1', '2026-09-28T02:00:00Z', 'OPS-1', 'Private task');
  const first = { body: page([{ day: '2026-09-28', events: [secret] }], false) };
  const api = ledger((_body, nth) => (nth === 1 ? first : REVOKED));
  const view = await mount(projects(api.fetch));
  await settle();
  expect(view.text()).toContain('Private task');
  if (wait > 0) await settle(wait);
  act(() => {
    window.dispatchEvent(new Event('online'));
  });
  await settle();
  expect(api.asked.length).toBeGreaterThan(1);
  if (wait === 0) expect(api.asked).toHaveLength(2);
  expect(view.text()).not.toContain('Private task');
  expect(denied(view)).not.toBeNull();
});

const windowOf = (read: TaskLedgerResult, inZone = 'UTC'): LedgerRead => ({
  zone: inZone,
  query: null,
  ledger: read,
});
const WHOLE = { ...FIRST, days: [...FIRST.days, ...SECOND.days, ...THIRD.days], earlier: false };

it.each([
  ['the first page alone when nothing earlier is loaded', null, SECOND_OF_THREE, [null], FIRST],
  [
    'every page down to the oldest day loaded, as one answer',
    '2026-09-08',
    SECOND_OF_THREE,
    [null, '2026-09-22', '2026-09-15'],
    WHOLE,
  ],
  ['no further than the first refused page', '2026-09-08', null, [null, '2026-09-22'], null],
])('reading the window reads %s', async (_, through, second, asked, whole) => {
  const api = ledger(({ before }) => {
    if (before === null) return { body: FIRST };
    if (before === '2026-09-15') return { body: THIRD };
    return second === null ? REVOKED : { body: second };
  });
  const read = await readWindow(api.client, 'UTC', null, through);
  expect(befores(api)).toEqual(asked);
  if (whole === null) expect(read).toMatchObject(refused('SCOPE_NOT_GRANTED', ['task']));
  else expect(read).toEqual({ ok: true, value: windowOf(whole) });
});

it('an earlier page joins only the window it left from, below its days', () => {
  const window = windowOf(FIRST);
  const asking = { epoch: 3, failures: 1, zone: 'UTC', boundary: '2026-09-22' };
  const since = { epoch: 3, failures: 1 };
  expect(joins(asking, since, window)).toBe(true);
  expect(extend(window, SECOND).ledger.days).toEqual([...FIRST.days, ...SECOND.days]);
  expect(joins(asking, { ...since, epoch: 4 }, window)).toBe(false);
  expect(joins(asking, { ...since, failures: 2 }, window)).toBe(false);
  expect(joins(asking, since, windowOf(FIRST, 'Australia/Brisbane'))).toBe(false);
  expect(joins(asking, since, extend(window, SECOND))).toBe(false);
});
