// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The search on the Work log: a word is a person seen to act, a kind of change,
// or else a free word, which the server searches. The page says what it took
// it for, the address keeps it as `q`, and a new search starts a new window.

import { useLayoutEffect, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { WorkLog } from '../../apps/web/src/screens/projects/WorkLog.tsx';
import type { TaskLedgerResult } from '../../packages/core-wire/src/index.ts';
import { mount } from '../surfaces/mount.tsx';
import {
  BOX,
  FIRST,
  MORE,
  SECOND,
  denied,
  drawn,
  event,
  held,
  ledger,
  more,
  onTheFloor,
  openLog,
  openWorkLog,
  page,
  pinZone,
  projects,
  server,
  settle,
  tick,
  zone,
} from './work-log-stand-in.tsx';

pinZone();

const ev = (id: string, actorName: string, operation = 'task.update', key = `OPS-${id}`) => ({
  id,
  at: '2026-09-28T02:00:00Z',
  actorName,
  operation,
  task: { key, title: `Task ${key}` },
});
const on = (day: string, events: ReturnType<typeof ev>[], earlier = false): TaskLedgerResult =>
  page([{ day, events }], earlier);

const DAY = on('2026-09-28', [
  ev('a1', 'Ada Admin', 'task.comment'),
  ev('a2', 'Ada Admin'),
  ev('b1', 'Ben Brown', 'task.comment'),
  ev('c1', 'Cy Cole', 'task.complete'),
]);
const FOUND = on('2026-09-28', [ev('c1', 'Cy Cole', 'task.complete')]);
const ADA = on('2026-09-28', [ev('a1', 'Ada Admin')]);

type View = Awaited<ReturnType<typeof mount>>;
const line = (view: View, name: 'read' | 'count') =>
  view.find(`[data-ledger-${name}]`)?.textContent ?? null;
const box = (view: View) => (view.find('input[type="search"]') as HTMLInputElement).value;
const type = async (view: View, words: string) => {
  await view.type(BOX, words);
  await tick();
  await tick();
};

it.each([
  ['', ['a1', 'a2', 'b1', 'c1'], null],
  ['comment', ['a1', 'b1'], 'comments — 2 of them'],
  ['Ada comment', ['a1'], 'Ada Admin · comments — 1 of them'],
  ['Ada Ben', ['a1', 'a2', 'b1'], 'Ada Admin or Ben Brown — 3 of them'],
  ['Ben comments completed', ['b1'], 'Ben Brown · comments or completions — 1 of them'],
])(
  'people and kinds filter the days in view, with no second read: “%s”',
  async (words, ids, says) => {
    const { api, view } = await openLog([{ body: DAY }]);
    if (words !== '') await type(view, words);
    expect(drawn(view)).toEqual(ids);
    expect(line(view, 'read')).toBe(says === null ? null : `Reading this as ${says}`);
    expect(line(view, 'count')).toBe(`${String(ids.length)} of 4 entries`);
    expect(api.asked).toHaveLength(1);
  },
);

it.each([
  ['in full', false, '1 of 1 entries'],
  [
    'in part, past the 500 it reads',
    true,
    '1 of 1 entries; more match than the search reads (500+)',
  ],
])(
  'a free word is asked of the server and answered %s, and Clear takes it back',
  async (_, partly, says) => {
    const { api, view } = await openLog([
      { body: DAY },
      { body: { ...FOUND, more: partly } },
      { body: DAY },
    ]);
    await type(view, 'hinge');
    expect(api.asked.at(-1)).toMatchObject({ before: null, query: 'hinge' });
    expect(drawn(view)).toEqual(['c1']);
    expect(line(view, 'read')).toBe('Reading this as the words “hinge” — 1 of them');
    expect(line(view, 'count')).toBe(says);
    expect(view.find('[data-ledger-more-matches]') !== null).toBe(partly);
    expect(window.location.search + window.location.hash).toBe('?q=hinge#worklog');
    await view.click('.act__find button');
    await tick();
    expect(box(view)).toBe('');
    expect(line(view, 'read')).toBeNull();
    expect(line(view, 'count')).toBe('4 of 4 entries');
    expect(view.find('[data-ledger-more-matches]')).toBeNull();
    expect(api.asked.at(-1)).toEqual({ timeZone: zone, before: null });
    expect(drawn(view)).toEqual(['a1', 'a2', 'b1', 'c1']);
    expect(window.location.search + window.location.hash).toBe('#worklog');
  },
);

it('an address with q opens searched: the box holds the words and the first read asks them', async () => {
  window.history.replaceState(null, '', '/projects/?q=hinge#worklog');
  const api = server([{ body: FOUND }]);
  const view = await mount(projects(api.fetch));
  await tick();
  expect(box(view)).toBe('hinge');
  expect(api.asked).toHaveLength(1);
  expect(api.asked[0]).toMatchObject({ before: null, query: 'hinge' });
});

it('a search nothing passes says so, says what the log holds, and offers the clear', async () => {
  const { view } = await openLog([{ body: DAY }]);
  await type(view, 'Cy comment');
  expect(drawn(view)).toEqual([]);
  expect(view.find('.act__page .empty__title')?.textContent).toBe('Nothing matches that.');
  expect(view.find('.act__page .empty__desc')?.textContent).toMatch(
    /every change to a task you can see/u,
  );
  await view.click('.act__page .empty__action button');
  await tick();
  expect(drawn(view)).toEqual(['a1', 'a2', 'b1', 'c1']);
});

it.each(['Ben Brown', 'Ada Brown'])(
  'a person stays the person seen when the answer to a word names %s',
  async (other) => {
    const answer = { body: on('2026-09-27', [ev('b9', other)]) };
    const { api, view } = await openLog([{ body: ADA }, answer, answer]);
    await type(view, 'Ada hinge');
    expect(api.asked.map((body) => body['query'] ?? null)).toEqual([null, 'hinge']);
    expect(drawn(view)).toEqual([]);
    expect(line(view, 'read')).toBe('Reading this as Ada Admin · the words “hinge” — 0 of them');
  },
);

it('a person seen only in loaded earlier days is a person too, with no second search', async () => {
  const older = on('2026-09-15', [ev('d1', 'Dee Dunn')]);
  const { api, view } = await openLog([{ body: { ...ADA, earlier: true } }, { body: older }]);
  await view.click(MORE);
  await tick();
  expect(drawn(view)).toEqual(['a1', 'd1']);
  await type(view, 'Dee');
  expect(api.asked).toHaveLength(2);
  expect(drawn(view)).toEqual(['d1']);
  expect(line(view, 'read')).toBe('Reading this as Dee Dunn — 1 of them');
});

it('another reader, even one with an empty log, forgets the people the last one saw', async () => {
  const ben = { body: on('2026-09-28', [ev('b9', 'Ben Brown')]) };
  const api = server([{ body: ADA }, { body: page([], false) }, ben, ben]);
  const view = await mount(projects(api.fetch, 'alpha:owner'));
  await tick();
  await openWorkLog(view);
  await view.render(projects(api.fetch, 'alpha:other'));
  await tick();
  expect(drawn(view)).toEqual([]);
  await view.render(projects(api.fetch, 'alpha:owner'));
  await tick();
  expect(drawn(view)).toEqual(['b9']);
  await type(view, 'Ada');
  expect(api.asked.map((body) => body['query'] ?? null)).toEqual([null, null, null, 'ada']);
  expect(line(view, 'read')).not.toContain('Ada Admin');
});

it('Load earlier days stays when nothing in view passes, and finds the older match', async () => {
  const newest = on('2026-09-28', [ev('u1', 'Ada Admin')], true);
  const older = on('2026-09-15', [ev('c1', 'Ada Admin', 'task.comment')]);
  const { api, view } = await openLog([{ body: newest }, { body: older }]);
  expect(more(view)).not.toBeNull();
  await type(view, 'comment');
  expect(api.asked).toHaveLength(1);
  await view.click(MORE);
  await tick();
  expect(api.asked[1]).toEqual({ timeZone: zone, before: '2026-09-28' });
  expect(drawn(view)).toEqual(['c1']);
});

/** The searched window: the same two days as FIRST, other events. */
const SEARCHED = page(
  [
    { day: '2026-09-28', events: [event('h1', '2026-09-28T03:00:00Z', 'OPS-5', 'Hinge one')] },
    { day: '2026-09-22', events: [event('h2', '2026-09-22T03:00:00Z', 'OPS-6', 'Hinge two')] },
  ],
  true,
);
/** Runs `then` in the commit that starts a new search, before that search's read starts. */
function AsItCommits({ client, then }: { readonly client: OperationsClient; then: () => void }) {
  const [armed, setArmed] = useState(false);
  useLayoutEffect(() => {
    if (armed) then();
  }, [armed, then]);
  const arm = () => {
    setArmed(true);
  };
  return (
    <div onInputCapture={arm}>
      <WorkLog client={client} grantKey="alpha:ada" navigate={() => {}} />
    </div>
  );
}
const press = () => {
  (document.querySelector(MORE) as HTMLElement | null)?.click();
};
const runTheFloor = () => {
  vi.advanceTimersByTime(30_000);
};

const answering = () =>
  ledger(({ before, query }) => {
    if (before !== null) return { body: SECOND };
    return { body: query === 'hinge' ? SEARCHED : FIRST };
  });
const asked = (api: { readonly asked: readonly Record<string, unknown>[] }) =>
  api.asked.map((body) => [body['query'], body['before']]);

describe('a new search as it commits', () => {
  onTheFloor();

  it('a page pressed as a new search commits is not sent, and the new search’s button is free', async () => {
    const api = answering();
    const view = await mount(<AsItCommits client={api.client} then={press} />);
    await settle();
    await view.type(BOX, 'hinge');
    await settle();
    expect(asked(api)).toEqual([
      [undefined, null],
      ['hinge', null],
    ]);
    expect(drawn(view)).toEqual(['h1', 'h2']);
    expect(denied(view)).toBeNull();
    expect(more(view)?.hasAttribute('disabled')).toBe(false);
  });

  it('a refresh that runs as a new search commits reads only that search’s first page', async () => {
    const api = answering();
    const view = await mount(<AsItCommits client={api.client} then={runTheFloor} />);
    await settle();
    await view.click(MORE);
    await settle();
    expect(drawn(view)).toEqual(['e1', 'e2', 'e3']);
    await view.type(BOX, 'hinge');
    await settle();
    // The tick's read, then the new search's own.
    expect(asked(api).slice(2)).toEqual([
      ['hinge', null],
      ['hinge', null],
    ]);
    expect(drawn(view)).toEqual(['h1', 'h2']);
  });
});

describe('a search left and come back to', () => {
  onTheFloor();

  it('a page sent for one search is dropped after another search and back', async () => {
    const earlier = held();
    const api = ledger(({ before }) => (before === null ? { body: FIRST } : earlier.response));
    const view = await mount(projects(api.fetch));
    await settle();
    await view.type(BOX, 'hinge');
    await settle();
    await view.click(MORE);
    for (const words of ['gate', 'hinge']) {
      // oxlint-disable-next-line no-await-in-loop -- one search after the other
      await view.type(BOX, words);
      // oxlint-disable-next-line no-await-in-loop -- one search after the other
      await settle();
    }
    expect(asked(api)).toEqual([
      [undefined, null],
      ['hinge', null],
      ['hinge', '2026-09-22'],
      ['gate', null],
      ['hinge', null],
    ]);
    earlier.release(SECOND);
    await settle();
    expect(drawn(view)).toEqual(['e1', 'e2']);
    expect(more(view)?.hasAttribute('disabled')).toBe(false);
  });
});
