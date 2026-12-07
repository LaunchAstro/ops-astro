// SPDX-License-Identifier: AGPL-3.0-only
//
// #2596, Sol S2607-5: a kept answer is drawn while its read runs again quietly,
// with no `loading` between. That read is still in flight, so the rollup floor
// waits for it as for any other, rather than starting another every 30 s: a
// refusal slower than the floor withdraws the kept answer when it lands, and a
// slow answer lands too.

// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { useRead } from '../../apps/web/src/data/use-read.ts';
import { KeptReads, KeptReadsContext } from '../../apps/web/src/data/kept-reads.ts';
import { FLOOR_MS } from '../../apps/web/src/data/live.ts';
import { createRollupFloor, type RollupFloor } from '../../apps/web/src/data/rollup-floor.ts';
import type { CallResult } from '../../apps/web/src/operations/client.ts';
import { mount, type Mounted } from './mount.tsx';

interface Rows {
  readonly rows: readonly string[];
}

const GRANT = 'alpha:ada:0';
const DENIED: CallResult<Rows> = { refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] };
/** Slower than the floor: every read answers this long after it starts. */
const SLOW_MS = FLOOR_MS + 5_000;

const views: Mounted[] = [];
afterEach(async () => {
  await Promise.all(views.splice(0).map((view) => view.unmount()));
  vi.useRealTimers();
});

async function pass(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Each mounted board's `reload`, as a live change or its fallback calls it. */
const reloads: (() => void)[] = [];

function Board(props: { floor: RollupFloor; answer: CallResult<Rows>; reads: { n: number } }) {
  const { state, reload } = useRead<Rows>({
    grantKey: GRANT,
    keep: 'task.board {}',
    deps: [],
    rollup: props.floor,
    run: async () => {
      props.reads.n += 1;
      return await new Promise<CallResult<Rows>>((resolve) => {
        setTimeout(() => {
          resolve(props.answer);
        }, SLOW_MS);
      });
    },
  });
  reloads.push(reload);
  const value = state.outcome === 'ready' ? state.value.rows.join(',') : state.outcome;
  return <p>{value}</p>;
}

/** The board come back to, its answer kept under the grant, and read again slower than the floor. */
async function cameBack(answer: CallResult<Rows>) {
  vi.useFakeTimers({ now: 1_000_000 });
  const store = new KeptReads(GRANT);
  const value = { rows: ['SAVED-BOARD'] };
  store.keep<Rows>('task.board {}', {
    outcome: 'ready',
    value,
    refusal: null,
    because: null,
    grantKey: GRANT,
  });
  const reads = { n: 0 };
  const floor = createRollupFloor({ visible: () => true });
  const page = (): ReactElement => (
    <KeptReadsContext.Provider value={store}>
      <Board floor={floor} answer={answer} reads={reads} />
    </KeptReadsContext.Provider>
  );
  const view = await mount(page());
  views.push(view);
  return { store, reads, view };
}

it('S2607-5: a refusal slower than the floor withdraws the kept board when it lands', async () => {
  const { store, reads, view } = await cameBack(DENIED);
  expect(view.text()).toContain('SAVED-BOARD');
  expect(reads.n).toBe(1);

  await pass(FLOOR_MS);
  // The floor found the quiet read in flight and waited for it.
  expect(reads.n).toBe(1);
  await pass(SLOW_MS - FLOOR_MS);
  expect(view.text()).not.toContain('SAVED-BOARD');
  expect(view.text()).toContain('denied');
  expect(store.kept(GRANT, 'task.board {}')).toBeNull();
});

it('S2607-5: an answer slower than the floor lands over the kept board', async () => {
  const { reads, view } = await cameBack({ ok: true, value: { rows: ['FRESH-BOARD'] } });
  await pass(SLOW_MS);
  expect(reads.n).toBe(1);
  expect(view.text()).toContain('FRESH-BOARD');
});

it('S2607-5: a refusal of a quiet read another reload superseded still withdraws the kept board', async () => {
  const { store, reads, view } = await cameBack(DENIED);
  // A live change (or the live channel's fallback) reads again before the quiet read answers.
  await pass(FLOOR_MS - 1_000);
  await act(() => {
    reloads.at(-1)?.();
  });
  expect(reads.n).toBe(2);
  // The first read's refusal lands after the second began: the kept board goes all the same.
  await pass(SLOW_MS - FLOOR_MS + 1_000);
  expect(view.text()).not.toContain('SAVED-BOARD');
  expect(store.kept(GRANT, 'task.board {}')).toBeNull();
});

it('S2607-6: a refusal that lands after its page was left still empties the kept store', async () => {
  const { store, reads, view } = await cameBack(DENIED);
  expect(reads.n).toBe(1);
  // The page is left while its quiet read is in flight; the refusal lands afterwards.
  await pass(10_000);
  await view.unmount();
  views.splice(views.indexOf(view), 1);
  await pass(SLOW_MS);
  expect(store.kept(GRANT, 'task.board {}')).toBeNull();
});
