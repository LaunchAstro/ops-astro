// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The Work log when the reader changes. The next one starts a window of their
// own from the newest days: what was sent for the last one, an earlier page
// or a refresh, answered or refused, draws nothing in it and holds nothing back.
// A switch that suspends has not happened until it commits: the reader still
// drawn keeps the window, its search and its earlier days.

import { Suspense, act, startTransition, useState, type ReactElement } from 'react';
import { beforeEach, expect, it } from 'vitest';
import type { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { WorkLog } from '../../apps/web/src/screens/projects/WorkLog.tsx';
import { mount } from '../surfaces/mount.tsx';
import {
  BOX,
  FIRST,
  MORE,
  REVOKED,
  SECOND,
  befores,
  denied,
  drawn,
  held,
  ledger,
  more,
  onTheFloor,
  page,
  pinZone,
  projects,
  server,
  settle,
  zone,
} from './work-log-stand-in.tsx';

pinZone();
onTheFloor();

const EMPTY = page([], false);
const log = (client: OperationsClient, grantKey: string): ReactElement => (
  <WorkLog client={client} grantKey={grantKey} navigate={() => {}} />
);
const queries = (api: { readonly asked: readonly Record<string, unknown>[] }) =>
  api.asked.map((body) => [body['query'], body['before']]);

it.each([
  ['granted, once Ben reads', ['ben'], SECOND, FIRST],
  ['refused, once Ben reads', ['ben'], REVOKED.body, FIRST],
  ['granted, once Ben reads an empty log', ['ben'], SECOND, EMPTY],
  ['granted, after Ada to Ben to Ada', ['ben', 'ada'], SECOND, FIRST],
  ['refused, after Ada to Ben to Ada', ['ben', 'ada'], REVOKED.body, FIRST],
])(
  'a page sent for Ada and %s, leaves the new window as drawn',
  async (_, readers, answer, own) => {
    const earlier = held();
    const api = ledger(({ before }, nth) =>
      before === null ? { body: nth === 1 ? FIRST : own } : earlier.response,
    );
    const view = await mount(log(api.client, 'alpha:ada'));
    await settle();
    await view.click(MORE);
    for (const reader of readers) {
      // oxlint-disable-next-line no-await-in-loop -- one switch after the other
      await view.render(log(api.client, `alpha:${reader}`));
      // oxlint-disable-next-line no-await-in-loop -- one switch after the other
      await settle();
    }
    expect(befores(api)).toEqual([null, '2026-09-22', ...readers.map(() => null)]);
    expect(api.asked.at(-1)).toEqual({ timeZone: zone, before: null });
    const ids = own === FIRST ? ['e1', 'e2'] : [];
    expect(drawn(view)).toEqual(ids);
    earlier.release(answer);
    await settle();
    expect(drawn(view)).toEqual(ids);
    expect(view.text()).not.toContain('Oil the hinge');
    expect(denied(view)).toBeNull();
    expect(more(view)?.hasAttribute('disabled')).toBe(own === FIRST ? false : undefined);
  },
);

it('the last reader’s late page leaves the new reader’s own page on its way', async () => {
  const [old, own] = [held(), held()];
  const api = server([{ body: FIRST }, old.response, { body: FIRST }, own.response]);
  const view = await mount(projects(api.fetch, 'alpha:owner'));
  await settle();
  await view.click(MORE);
  await view.render(projects(api.fetch, 'alpha:other'));
  await settle();
  await view.click(MORE);
  old.release(SECOND);
  await settle();
  expect(more(view)?.hasAttribute('disabled')).toBe(true);
  expect(drawn(view)).toEqual(['e1', 'e2']);
  own.release(SECOND);
  await settle();
  expect(api.asked).toHaveLength(4);
  expect(drawn(view)).toEqual(['e1', 'e2', 'e3']);
});

it.each([
  ['business', 'bravo', 'ada'],
  ['person', 'alpha', 'ben'],
])('another %s draws nothing of the last one’s held refresh and page', async (_, business, who) => {
  const [earlier, refresh] = [held(), held()];
  const old = ledger(({ before }, nth) => {
    if (before !== null) return earlier.response;
    return nth === 1 ? { body: FIRST } : refresh.response;
  });
  const next = ledger(() => ({ body: EMPTY }), business);
  const view = await mount(log(old.client, 'alpha:ada'));
  await settle();
  await view.click(MORE);
  await settle(30_000);
  expect(befores(old)).toEqual([null, '2026-09-22', null]);
  await view.render(log(next.client, `${business}:${who}`));
  await settle();
  // Before the last one's answers land, too: nothing of theirs stands even for a moment.
  expect(drawn(view)).toEqual([]);
  earlier.release(SECOND);
  refresh.release(FIRST);
  await settle();
  expect(drawn(view)).toEqual([]);
  await settle(30_000);
  expect(drawn(view)).toEqual([]);
  expect(befores(next)).toEqual([null, null]);
  expect(old.asked).toHaveLength(3);
  expect(next.urls.every((url) => url.startsWith(`/api/b/${business}/`))).toBe(true);
});

const online = async () => {
  await act(() => {
    window.dispatchEvent(new Event('online'));
  });
};

it('the last reader’s queued refresh cannot take away the new reader’s denial', async () => {
  const pending = held();
  const ada = ledger((_, nth) => (nth === 1 ? { body: FIRST } : pending.response));
  const ben = ledger(() => REVOKED);
  const view = await mount(log(ada.client, 'alpha:ada'));
  await settle();
  expect(view.text()).toContain('Fix the gate');
  await online();
  expect(ada.asked).toHaveLength(2);
  await online();
  await view.render(log(ben.client, 'alpha:ben'));
  await settle();
  expect(denied(view)).not.toBeNull();
  pending.release(FIRST);
  await settle();
  await settle();
  expect(denied(view)).not.toBeNull();
  expect(view.find('[data-outcome="loading"]')).toBeNull();
});

const never = new Promise<void>(() => {});
/** Renders the gate stopped: nought means the switch was never tried. */
let suspended = 0;
beforeEach(() => {
  suspended = 0;
});
function Gate({ shut }: { readonly shut: boolean }): null {
  if (!shut) return null;
  suspended += 1;
  throw never;
}
let toBen: (next: boolean) => void = () => {};
/** Ada's Work log; a switch to Ben suspends until `.let-go` is pressed. */
function Suspending({ client }: { readonly client: OperationsClient }): ReactElement {
  const [pending, setPending] = useState(false);
  const [hold, setHold] = useState(true);
  toBen = (next) => {
    startTransition(() => {
      setPending(next);
    });
  };
  const letGo = () => {
    setHold(false);
  };
  return (
    <Suspense fallback={<p>Pending owner</p>}>
      {log(client, pending ? 'alpha:ben' : 'alpha:ada')}
      <Gate shut={pending && hold} />
      <button type="button" className="let-go" onClick={letGo} />
    </Suspense>
  );
}

it.each([
  ['given up, keeps the page through the next refresh', false],
  ['committed, starts from the newest days without the page', true],
])('a page answered during a suspended switch joins; the switch, %s', async (_, commits) => {
  const earlier = held();
  const api = ledger(({ before }, nth) => {
    if (before === null) return { body: FIRST };
    return nth === 2 ? earlier.response : { body: SECOND };
  });
  const view = await mount(<Suspending client={api.client} />);
  await settle();
  await view.click(MORE);
  await act(() => {
    toBen(true);
  });
  expect(suspended).toBeGreaterThan(0);
  expect(view.text()).not.toContain('Pending owner');
  earlier.release(SECOND);
  await settle();
  expect(drawn(view)).toEqual(['e1', 'e2', 'e3']);
  if (commits) await view.click('.let-go');
  else
    await act(() => {
      toBen(false);
    });
  await settle(commits ? 1 : 30_000);
  expect(befores(api)).toEqual([null, '2026-09-22', null, ...(commits ? [] : ['2026-09-22'])]);
  expect(drawn(view)).toEqual(commits ? ['e1', 'e2'] : ['e1', 'e2', 'e3']);
  if (commits) expect(more(view)?.hasAttribute('disabled')).toBe(false);
});

// Ada has seen herself act, so her name filters the days and no words are asked.
// Ben has seen nobody: in the render that never commits the name is a free word.
it.each(['', 'ada'])(
  'a suspended switch leaves Ada’s refresh her earlier days and her search “%s”',
  async (words) => {
    const api = ledger(({ before }) => ({ body: before === null ? FIRST : SECOND }));
    const view = await mount(<Suspending client={api.client} />);
    await settle();
    await view.click(MORE);
    await settle();
    if (words !== '') await view.type(BOX, words);
    await settle();
    const window = [
      [undefined, null],
      [undefined, '2026-09-22'],
    ];
    expect(queries(api)).toEqual(window);
    expect(drawn(view)).toEqual(['e1', 'e2', 'e3']);
    await act(() => {
      toBen(true);
    });
    expect(suspended).toBeGreaterThan(0);
    expect(view.text()).not.toContain('Pending owner');
    expect(drawn(view)).toEqual(['e1', 'e2', 'e3']);
    await settle(30_000);
    expect(queries(api)).toEqual([...window, ...window]);
    expect(drawn(view)).toEqual(['e1', 'e2', 'e3']);
  },
);
