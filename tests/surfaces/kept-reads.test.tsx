// SPDX-License-Identifier: AGPL-3.0-only
//
// #2596: a screen come back to draws its last answer at once and reads again
// behind it. The answer is kept for one grant only: a new grant key, a sign-out
// included, starts from nothing, and a refusal of any kept read (the grant was
// taken away) empties every answer kept under the grant before the next render.

// @vitest-environment jsdom
import { act, StrictMode, type ReactElement } from 'react';
import { afterEach, expect, it } from 'vitest';
import { AuthorisedRead } from '../../apps/web/src/data/authorised-read.ts';
import { useRead } from '../../apps/web/src/data/use-read.ts';
import {
  KEPT_ANSWERS_MAX,
  KeptReads,
  KeptReadsContext,
  useKeptReads,
} from '../../apps/web/src/data/kept-reads.ts';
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

function Reader(props: { grantKey: string; name: string; keep: boolean; at: Server }) {
  const { state } = useRead<Rows>({
    grantKey: props.grantKey,
    run: props.at.run,
    deps: [],
    ...(props.keep ? { keep: props.name } : {}),
  });
  return (
    <RecordState state={state} subject={props.name}>
      {(value) => <p data-rows={props.name}>{value.rows.join(',')}</p>}
    </RecordState>
  );
}

/** The app shell's part: one store per grant key, and the page in hand. */
function Tab(props: {
  grantKey: string;
  page: string | null;
  keep?: boolean;
  at: Server;
}): ReactElement {
  const kept = useKeptReads(props.grantKey);
  return (
    <KeptReadsContext.Provider value={kept}>
      {props.page === null ? (
        <p>another page</p>
      ) : (
        <Reader
          key={props.page}
          grantKey={props.grantKey}
          name={props.page}
          keep={props.keep ?? true}
          at={props.at}
        />
      )}
    </KeptReadsContext.Provider>
  );
}

const views: Mounted[] = [];
afterEach(async () => {
  await Promise.all(views.splice(0).map((view) => view.unmount()));
});

async function open(at: Server, grantKey: string, page: string | null, keep = true) {
  const view = await mount(<Tab grantKey={grantKey} page={page} keep={keep} at={at} />);
  views.push(view);
  const go = async (to: string | null, key = grantKey) => {
    await view.render(<Tab grantKey={key} page={to} keep={keep} at={at} />);
  };
  return { view, go };
}

const outcome = (view: Mounted): string | null =>
  (view.find('[data-outcome]') as HTMLElement | null)?.dataset['outcome'] ?? null;

const settled = (grantKey: string) =>
  ({
    outcome: 'ready',
    value: { rows: [grantKey] },
    refusal: null,
    because: null,
    grantKey,
  }) as const;

it('a page come back to draws its last answer at once and reads again behind it', async () => {
  const at = server();
  const { view, go } = await open(at, 'alpha:ada:0', 'tasks');
  await at.answer(at.rows('first answer'));
  expect(view.text()).toContain('first answer');

  await go(null);
  await go('tasks');
  // Drawn in the render that mounts the page, while its new read is still out.
  expect(at.waiting).toBe(1);
  expect(view.text()).toContain('first answer');
  expect(view.text()).not.toContain('Loading');
  expect(outcome(view)).toBe('ready');

  await at.answer(at.rows('second answer'));
  expect(view.text()).toContain('second answer');
  expect(view.text()).not.toContain('first answer');
  expect(outcome(view)).toBe('ready');
});

it('a read that names no keep key is not kept', async () => {
  const at = server();
  const { view, go } = await open(at, 'alpha:ada:0', 'tasks', false);
  await at.answer(at.rows('first answer'));
  await go(null);
  await go('tasks');
  expect(view.text()).not.toContain('first answer');
  expect(view.text()).toContain('Loading the tasks');
});

it('a new grant key starts from nothing, and so does coming back to the old one', async () => {
  const at = server();
  const { view, go } = await open(at, 'alpha:ada:0', 'tasks');
  await at.answer(at.rows('alpha answer'));
  await go(null);

  // Another business for the same person: nothing of alpha's, not for one render.
  await go('tasks', 'bravo:ada:0');
  expect(view.text()).not.toContain('alpha answer');
  expect(view.text()).toContain('Loading the tasks');
  await at.answer(at.rows('bravo answer'));
  await go(null, 'bravo:ada:0');

  // Back to alpha: the store was emptied when the key moved, so nothing is kept.
  await go('tasks', 'alpha:ada:0');
  expect(view.text()).not.toContain('alpha answer');
  expect(view.text()).not.toContain('bravo answer');
  expect(view.text()).toContain('Loading the tasks');
});

it('signed out, then in as someone else: nothing of the first person shows', async () => {
  const at = server();
  const { view, go } = await open(at, 'alpha:ada:0', 'tasks');
  await at.answer(at.rows('ada answer'));
  // Signed out: the grant key is the anonymous one, then the next person's.
  await go(null, 'anonymous');
  await go('tasks', 'alpha:mia:1');
  expect(view.text()).not.toContain('ada answer');
  expect(view.text()).toContain('Loading the tasks');
});

it('grant taken away: a refusal empties every answer kept under the grant', async () => {
  const at = server();
  const { view, go } = await open(at, 'alpha:ada:0', 'tasks');
  await at.answer(at.rows('tasks answer'));
  await go('inbox');
  await at.answer(at.rows('inbox answer'));
  await go('tasks');
  expect(view.text()).toContain('tasks answer');

  // The server now refuses: the next render draws the refusal and no rows.
  await at.answer(DENIED);
  expect(outcome(view)).toBe('denied');
  expect(view.text()).not.toContain('tasks answer');

  // The inbox's answer was kept under the same grant: it is gone too.
  await go('inbox');
  expect(view.text()).not.toContain('inbox answer');
  expect(view.text()).toContain('Loading the inbox');
  await go('tasks');
  expect(view.text()).not.toContain('tasks answer');
  expect(view.text()).toContain('Loading the tasks');
});

it('an outage drops the answer it followed', async () => {
  const at = server();
  const { view, go } = await open(at, 'alpha:ada:0', 'tasks');
  await at.answer(at.rows('tasks answer'));
  await go(null);
  await go('tasks');
  await at.answer({ unavailable: true, because: 'The API did not answer.' });
  await go(null);
  await go('tasks');
  expect(view.text()).not.toContain('tasks answer');
  expect(view.text()).toContain('Loading the tasks');
});

it('an emptied store keeps nothing more, so a late answer of a left grant has no home', () => {
  const store = new KeptReads('alpha:ada:0');
  store.empty();
  store.keep('tasks', settled('alpha:ada:0'));
  expect(store.kept('alpha:ada:0', 'tasks')).toBeNull();
});

it('an answer is kept only for the grant key the store holds', () => {
  const store = new KeptReads('alpha:ada:0');
  store.keep('tasks', settled('bravo:ada:0'));
  expect(store.kept('alpha:ada:0', 'tasks')).toBeNull();
  store.keep('tasks', settled('alpha:ada:0'));
  expect(store.kept('bravo:ada:0', 'tasks')).toBeNull();
  expect(store.kept('alpha:ada:0', 'tasks')?.value).toEqual({ rows: ['alpha:ada:0'] });
});

it('under StrictMode (the development build), the kept answer is still drawn at once', async () => {
  const at = server();
  const strict = (page: string | null) => (
    <StrictMode>
      <Tab grantKey="alpha:ada:0" page={page} at={at} />
    </StrictMode>
  );
  const view = await mount(strict('tasks'));
  views.push(view);
  // StrictMode mounts twice, so the first read was asked twice; the last one draws.
  // eslint-disable-next-line no-await-in-loop -- each answer lands before the next is offered
  while (at.waiting > 1) await at.answer(at.rows('superseded'));
  await at.answer(at.rows('first answer'));
  await view.render(strict(null));
  await view.render(strict('tasks'));
  expect(at.waiting).toBeGreaterThan(0);
  expect(view.text()).toContain('first answer');
  expect(view.text()).not.toContain('Loading');
});

it('under StrictMode, a refusal of the read the first mount started still empties the store', async () => {
  const at = server();
  const store = new KeptReads('alpha:ada:0');
  store.keep('tasks', settled('alpha:ada:0'));
  const page = (name: string | null) => (
    <StrictMode>
      <KeptReadsContext.Provider value={store}>
        {name === null ? (
          <p>another page</p>
        ) : (
          <Reader key={name} grantKey="alpha:ada:0" name={name} keep at={at} />
        )}
      </KeptReadsContext.Provider>
    </StrictMode>
  );
  const view = await mount(page('tasks'));
  views.push(view);
  // StrictMode ran the effect twice: the first run's read was retired with its projection.
  expect(at.waiting).toBe(2);
  expect(view.text()).toContain('alpha:ada:0');
  await at.answer(DENIED);
  expect(store.kept('alpha:ada:0', 'tasks')).toBeNull();
});

it('an outage of a read whose page was left drops the answer it followed', async () => {
  const at = server();
  const { view, go } = await open(at, 'alpha:ada:0', 'tasks');
  await at.answer(at.rows('tasks answer'));
  await go(null);
  await go('tasks');
  expect(view.text()).toContain('tasks answer');
  // Left before the read again answers; it answers with an outage.
  await go(null);
  await at.answer({ unavailable: true, because: 'The API did not answer.' });
  await go('tasks');
  expect(view.text()).not.toContain('tasks answer');
  expect(view.text()).toContain('Loading the tasks');
});

it('a store keeps a bounded number of answers, dropping the oldest first', () => {
  const store = new KeptReads('alpha:ada:0');
  for (let at = 0; at <= KEPT_ANSWERS_MAX; at += 1)
    store.keep(`read ${String(at)}`, settled('alpha:ada:0'));
  expect(store.kept('alpha:ada:0', 'read 0')).toBeNull();
  expect(store.kept('alpha:ada:0', 'read 1')).not.toBeNull();
  expect(store.kept('alpha:ada:0', `read ${String(KEPT_ANSWERS_MAX)}`)).not.toBeNull();
});

it('a key refused again before it answers withdraws nothing more, so a page cannot read in a loop', () => {
  const store = new KeptReads('alpha:ada:0');
  let withdrawn = 0;
  store.onRefusal(() => {
    withdrawn += 1;
  });
  const denied = {
    outcome: 'denied',
    value: null,
    refusal: DENIED as Extract<CallResult<Rows>, { refused: true }>,
    because: null,
    grantKey: 'alpha:ada:0',
  } as const;
  store.keep('board', denied);
  store.keep('inbox', settled('alpha:ada:0'));
  store.keep('board', denied);
  // Refused again: the store is emptied all the same, but nothing is withdrawn again.
  expect(withdrawn).toBe(1);
  expect(store.kept('alpha:ada:0', 'inbox')).toBeNull();
  // Once it answers, its next refusal is news again.
  store.keep('board', settled('alpha:ada:0'));
  store.keep('board', denied);
  expect(withdrawn).toBe(2);
  // Another key's first refusal withdraws too.
  store.keep('inbox', denied);
  expect(withdrawn).toBe(3);
});

it('a withdrawn projection refuses every answer minted before it, read again or not', () => {
  const states: string[] = [];
  const read = new AuthorisedRead<Rows>({
    grantKey: 'alpha:ada:0',
    onState: (state) => states.push(state.outcome),
    from: settled('alpha:ada:0'),
  });
  const before = read.begin();
  read.withdraw();
  expect(read.state.outcome).toBe('loading');
  expect(read.accept(before, { ok: true, value: { rows: ['PRE-WITHDRAW'] } }, 'alpha:ada:0')).toBe(
    false,
  );
  expect(read.state.outcome).toBe('loading');
  expect(states).toEqual(['loading']);
});

it('a projection opens with a kept answer only of its own grant', () => {
  const read = new AuthorisedRead<Rows>({
    grantKey: 'bravo:ada:0',
    onState: () => {},
    from: settled('alpha:ada:0'),
  });
  expect(read.state.outcome).toBe('loading');
  expect(read.reading).toBe(true);
  read.begin();
  expect(read.state.outcome).toBe('loading');
  expect(read.state.outcome === 'loading' && read.state.previous).toBeNull();
});
