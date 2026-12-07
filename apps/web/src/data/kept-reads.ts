// SPDX-License-Identifier: AGPL-3.0-only
//
// #2596: the answers a tab keeps between pages, so a screen come back to draws
// its last answer at once and reads again behind it (`useRead`'s `keep`).
//
// **One store per grant key, never shared across one.** The application holds
// a store for the grant key it renders under (`useKeptReads`). When the key
// moves (a sign-out, a sign-in as another person, another business) the held
// store is emptied and retired in the render that sees the move, and a new,
// empty one takes its place, so no answer of another person or an older grant
// can be drawn, not for one render. Coming back to an earlier key does not
// bring its answers back: they were emptied when it was left. A retired store
// keeps nothing more, so a read of the left grant that lands late has no home.
//
// **A refusal empties the store.** A kept read refused means the reader's
// authority moved under the tab (a grant taken away). Nothing kept under the
// grant is trusted after that: every kept answer goes, before the render that
// draws the refusal. An outage drops only the answer it followed, as
// `AuthorisedRead` does (B7).
//
// Only settled answers (`ready`, `empty`) are kept, and only in memory: a
// reload of the tab starts from nothing.

import { createContext, useContext, useRef, useState } from 'react';
import type { ReadState } from './authorised-read.ts';

/** An answer the read settled on: what a store keeps. */
export type Settled<T> = Extract<ReadState<T>, { readonly outcome: 'ready' | 'empty' }>;

export class KeptReads {
  readonly grantKey: string;
  readonly #answers = new Map<string, Settled<unknown>>();
  #retired = false;

  constructor(grantKey: string) {
    this.grantKey = grantKey;
  }

  /** The answer kept under `key`, only for the grant this store holds; null otherwise. */
  kept<T>(grantKey: string, key: string): Settled<T> | null {
    if (this.#retired || grantKey !== this.grantKey) return null;
    return (this.#answers.get(key) as Settled<T> | undefined) ?? null;
  }

  /** Offer a published state of the read named `key`. */
  keep<T>(key: string, state: ReadState<T>): void {
    if (this.#retired || state.grantKey !== this.grantKey) return;
    // A refusal: the grant moved under the tab, so nothing kept under it stands.
    if (state.outcome === 'denied') this.#answers.clear();
    else if (state.outcome === 'unavailable') this.#answers.delete(key);
    else if (state.outcome !== 'loading') this.#answers.set(key, state);
  }

  /** Forget every answer and keep nothing more: the grant has been left. */
  empty(): void {
    this.#retired = true;
    this.#answers.clear();
  }
}

/** What each kept answer was, by the state it opened a read with (`seeded`). */
const seeds = new WeakMap<ReadState<unknown>, Settled<unknown>['outcome']>();
/** The one state each kept answer opens reads with, so a read opened again draws no change. */
const opens = new WeakMap<Settled<unknown>, ReadState<unknown>>();

/**
 * The state a read opens with when an answer was kept: `loading`, its previous
 * answer the kept one, as a re-read in flight holds it (`AuthorisedRead.begin`).
 */
export function seeded<T>(kept: Settled<T>): ReadState<T> {
  const made = opens.get(kept) as ReadState<T> | undefined;
  if (made !== undefined) return made;
  const state: ReadState<T> = {
    outcome: 'loading',
    previous: kept.value,
    refusal: null,
    because: null,
    grantKey: kept.grantKey,
  };
  seeds.set(state, kept.outcome);
  opens.set(kept, state);
  return state;
}

/** Whether `state` opened a read from a kept answer, and that answer's outcome; null if not. */
export const keptOutcome = (state: ReadState<unknown>): Settled<unknown>['outcome'] | null =>
  seeds.get(state) ?? null;

/** The store of the grant the application renders under; null where none is held. */
export const KeptReadsContext = createContext<KeptReads | null>(null);

/**
 * The store for `grantKey`. A changed key empties and retires the held store
 * in this render, before anything under it renders, and holds a new one.
 */
export function useKeptReads(grantKey: string): KeptReads {
  const held = useRef<KeptReads | null>(null);
  if (held.current?.grantKey !== grantKey) {
    held.current?.empty();
    held.current = new KeptReads(grantKey);
  }
  return held.current;
}

/**
 * A read's part in the store (`useRead`'s `keep`). `seed` is the state the
 * screen's first render draws: the kept answer's, when one was kept. `from`
 * is the state each projection opens with, looked up again in the store held
 * now, so an effect run again (StrictMode, a new grant) finds what is kept
 * for its own grant, or nothing. `keeper` offers every published state, kept
 * or (a refusal) emptying, before the render that draws it, to the store of
 * the grant the effect run belongs to: a later store is another grant's.
 */
export function useKept<T>(grantKey: string, key: string | undefined) {
  const store = useContext(KeptReadsContext);
  const current = useRef(store);
  current.current = store;
  const look = (held: KeptReads | null, under: string): ReadState<T> | null => {
    const answer = key === undefined ? null : (held?.kept<T>(under, key) ?? null);
    return answer === null ? null : seeded(answer);
  };
  const [seed] = useState(() => look(store, grantKey));
  return {
    seed,
    from: (under: string): ReadState<T> | undefined => look(current.current, under) ?? undefined,
    keeper: (): ((state: ReadState<T>) => void) => {
      const held = key === undefined ? null : current.current;
      return (state) => {
        if (key !== undefined) held?.keep(key, state);
      };
    },
  };
}
