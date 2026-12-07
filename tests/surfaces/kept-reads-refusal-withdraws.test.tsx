// SPDX-License-Identifier: AGPL-3.0-only
//
// #2596, Sol S2607-1: a refusal of one kept read withdraws every mounted kept
// read under the grant, and an answer of a read begun before the refusal is
// neither drawn nor kept.

// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { useRead } from '../../apps/web/src/data/use-read.ts';
import { KeptReads, KeptReadsContext } from '../../apps/web/src/data/kept-reads.ts';
import { RecordState } from '../../apps/web/src/views/record-state.tsx';
import type { CallResult } from '../../apps/web/src/operations/client.ts';
import { mount, settle, type Mounted } from './mount.tsx';

interface Rows {
  readonly rows: readonly string[];
}

const DENIED: CallResult<Rows> = {
  refused: true,
  code: 'SCOPE_NOT_GRANTED',
  names: [],
  fixes: [],
};

/** The server: every read waits until the test answers it. */
function server() {
  const waiting: ((result: CallResult<Rows>) => void)[] = [];
  return {
    run: () =>
      new Promise<CallResult<Rows>>((resolve) => {
        waiting.push(resolve);
      }),
    answer: async (result: CallResult<Rows>) => {
      const next = waiting.shift();
      if (next === undefined) throw new Error('no read is waiting');
      await act(() => {
        next(result);
      });
      await settle();
    },
    rows: (...rows: string[]): CallResult<Rows> => ({ ok: true, value: { rows } }),
    get waiting() {
      return waiting.length;
    },
  };
}

type Server = ReturnType<typeof server>;

const views: Mounted[] = [];
afterEach(async () => {
  await Promise.all(views.splice(0).map((view) => view.unmount()));
});

/** Each mounted reader's `land`: an answer the screen read itself. */
const landers = new Map<string, (result: CallResult<Rows>) => void>();

/** Two kept readers on one page, each with its own server, and a way to read each again. */
function Pair(props: {
  store: KeptReads;
  board: Server;
  inbox: Server;
  reload: Map<string, () => void>;
}) {
  return (
    <KeptReadsContext.Provider value={props.store}>
      <Held name="board" at={props.board} reload={props.reload} />
      <Held name="inbox" at={props.inbox} reload={props.reload} />
    </KeptReadsContext.Provider>
  );
}

function Held(props: { name: string; at: Server; reload: Map<string, () => void> }) {
  const { state, reload, land } = useRead<Rows>({
    grantKey: 'alpha:ada:0',
    run: props.at.run,
    deps: [],
    keep: props.name,
  });
  props.reload.set(props.name, reload);
  landers.set(props.name, land);
  return (
    <RecordState state={state} subject={props.name} keep>
      {(value) => <p>{value.rows.join(',')}</p>}
    </RecordState>
  );
}

it('S2607-1: a refusal withdraws every mounted kept read, and a read begun before it is not kept', async () => {
  const board = server();
  const inbox = server();
  const reload = new Map<string, () => void>();
  // One store for the grant, as the app holds it: the page is left and opened again under it.
  const store = new KeptReads('alpha:ada:0');
  const view = await mount(<Pair store={store} board={board} inbox={inbox} reload={reload} />);
  views.push(view);
  await board.answer(board.rows('PRE-REFUSAL-BOARD'));
  await inbox.answer(inbox.rows('PRE-REFUSAL-INBOX'));
  // The board is read again and has not answered when the inbox is refused.
  await act(() => {
    reload.get('board')?.();
    reload.get('inbox')?.();
  });
  await inbox.answer(DENIED);
  expect(view.text()).not.toContain('PRE-REFUSAL-BOARD');
  expect(view.text()).not.toContain('PRE-REFUSAL-INBOX');
  // The board read begun before the refusal lands: it is neither drawn nor kept.
  await board.answer(board.rows('READ-STARTED-BEFORE-REFUSAL'));
  expect(view.text()).not.toContain('READ-STARTED-BEFORE-REFUSAL');
  await view.unmount();
  views.splice(views.indexOf(view), 1);
  expect(store.kept('alpha:ada:0', 'board')).toBeNull();
  const again = await mount(<Pair store={store} board={board} inbox={inbox} reload={reload} />);
  views.push(again);
  expect(again.text()).not.toContain('PRE-REFUSAL');
  expect(again.text()).not.toContain('READ-STARTED-BEFORE-REFUSAL');
});

it('a read begun before a repeated refusal is drawn but not kept, though the refusal withdraws nothing more', async () => {
  const board = server();
  const inbox = server();
  const reload = new Map<string, () => void>();
  const store = new KeptReads('alpha:ada:0');
  const view = await mount(<Pair store={store} board={board} inbox={inbox} reload={reload} />);
  views.push(view);
  await board.answer(board.rows('FIRST-BOARD'));
  await inbox.answer(DENIED);
  // The first refusal withdrew the board, which read again and answered after it.
  await board.answer(board.rows('AFTER-FIRST-REFUSAL'));
  expect(store.kept('alpha:ada:0', 'board')).not.toBeNull();
  // The board reads again; before it answers, the inbox is refused a second time.
  await act(() => {
    reload.get('board')?.();
    reload.get('inbox')?.();
  });
  await inbox.answer(DENIED);
  expect(store.kept('alpha:ada:0', 'board')).toBeNull();
  // Nothing more is withdrawn (no loop), so the board's read lands and is drawn, but never kept.
  await board.answer(board.rows('BEGUN-BEFORE-SECOND-REFUSAL'));
  expect(view.text()).toContain('BEGUN-BEFORE-SECOND-REFUSAL');
  expect(store.kept('alpha:ada:0', 'board')).toBeNull();
});

it('an answer a screen lands itself is drawn but never kept: the store cannot know when it was read', async () => {
  const board = server();
  const inbox = server();
  const reload = new Map<string, () => void>();
  const store = new KeptReads('alpha:ada:0');
  const view = await mount(<Pair store={store} board={board} inbox={inbox} reload={reload} />);
  views.push(view);
  await board.answer(board.rows('FIRST-BOARD'));
  await inbox.answer(inbox.rows('FIRST-INBOX'));
  // The screen's own call began before the inbox was refused; the refusal withdrew the
  // board, which read again; then the screen lands what its own call answered.
  await act(() => {
    reload.get('inbox')?.();
  });
  await inbox.answer(DENIED);
  await act(() => {
    landers.get('board')?.(board.rows('READ-BY-THE-SCREEN-BEFORE-REFUSAL'));
  });
  expect(view.text()).toContain('READ-BY-THE-SCREEN-BEFORE-REFUSAL');
  expect(store.kept('alpha:ada:0', 'board')).toBeNull();
});
