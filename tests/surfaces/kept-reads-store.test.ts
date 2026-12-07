// SPDX-License-Identifier: AGPL-3.0-only
//
// #2616: the kept-answer store and a projection's kept answer, without React.
// A store keeps answers only for its grant, keeps nothing once emptied, keeps
// a bounded number, and withdraws mounted reads once per refused key; a
// withdrawn projection refuses older answers; a projection opens only with
// its own grant's kept answer.

import { expect, it } from 'vitest';
import { AuthorisedRead } from '../../apps/web/src/data/authorised-read.ts';
import { KEPT_ANSWERS_MAX, KeptReads } from '../../apps/web/src/data/kept-reads.ts';
import type { CallResult } from '../../apps/web/src/operations/client.ts';

interface Rows {
  readonly rows: readonly string[];
}

const DENIED: CallResult<Rows> = {
  refused: true,
  code: 'SCOPE_NOT_GRANTED',
  names: [],
  fixes: [],
};

const settled = (grantKey: string) =>
  ({
    outcome: 'ready',
    value: { rows: [grantKey] },
    refusal: null,
    because: null,
    grantKey,
  }) as const;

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

it('an answer to a read begun before the latest refusal is not kept', () => {
  const store = new KeptReads('alpha:ada:0');
  const before = store.epoch;
  store.keep('inbox', {
    outcome: 'denied',
    value: null,
    refusal: DENIED as Extract<CallResult<Rows>, { refused: true }>,
    because: null,
    grantKey: 'alpha:ada:0',
  });
  store.keep('board', settled('alpha:ada:0'), before);
  expect(store.kept('alpha:ada:0', 'board')).toBeNull();
  store.keep('board', settled('alpha:ada:0'), store.epoch);
  expect(store.kept('alpha:ada:0', 'board')).not.toBeNull();
});
