// SPDX-License-Identifier: AGPL-3.0-only
//
// #2596, #2616: the answers a tab keeps between pages, so a screen come back
// to draws its last answer at once and reads again behind it (`useRead`'s
// `keep`).
//
// **One store per grant key and provider session, never shared across one.**
// The application holds a store for the grant key and session it renders under
// (`useKeptReads`). When the key moves (a sign-out, a sign-in as another
// person, another business), or the same person signs in again into a new
// session (a password sign-in, a step-up), the held store is emptied and
// retired in the render that sees the move, and a new,
// empty one takes its place, so no answer of another person or an older grant
// can be drawn, not for one render. Coming back to an earlier key does not
// bring its answers back: they were emptied when it was left. A retired store
// keeps nothing more, so a read of the left grant that lands late has no home.
//
// **A refusal empties the store.** A kept read refused means the reader's
// authority moved under the tab (a grant taken away). Nothing kept under the
// grant is trusted after that: every kept answer goes, before the render that
// draws the refusal; and every mounted kept read is withdrawn (drawn as a
// first read, its reads in flight refused, so none of them is kept) and read
// again. The store hears every refusal answering a kept read's request,
// whatever became of the read: drawn, superseded by a newer read, or its page
// left before the answer came (`useRead`'s `late`). A key refused again before
// it answers withdraws nothing more (a page could read in a loop), so an answer
// to a read begun before any refusal is never kept, whether or not it is drawn.
// An outage drops only the answer it followed, as `AuthorisedRead` does (B7),
// heard the same way.
//
// Only settled answers (`ready`, `empty`) are kept, only in memory (a reload
// of the tab starts from nothing), and at most `KEPT_ANSWERS_MAX` of them, the
// oldest dropped first. A kept answer opens a read as it settled, and the read
// refreshes it quietly, so a page that waits for a settled answer (a scoped
// board, My to-dos' scope) draws at once too.

import { createContext, useContext, useRef, useState } from 'react';
import type { ReadState } from './authorised-read.ts';
import { isRefusal, isUnavailable, type CallResult } from '../operations/client.ts';

/** An answer the read settled on: what a store keeps. */
export type Settled<T> = Extract<ReadState<T>, { readonly outcome: 'ready' | 'empty' }>;

/** The most answers one store keeps: one per read and scope visited, the oldest dropped first. */
export const KEPT_ANSWERS_MAX = 64;

export class KeptReads {
  readonly grantKey: string;
  readonly #answers = new Map<string, Settled<unknown>>();
  readonly #withdrawers = new Set<() => void>();
  /** Keys refused since they last answered: refused again, they withdraw nothing more. */
  readonly #refused = new Set<string>();
  /** Refusals heard so far: an answer is kept only from a read begun after the latest. */
  #epoch = 0;
  #retired = false;

  constructor(grantKey: string) {
    this.grantKey = grantKey;
  }

  /** The answer kept under `key`, only for the grant this store holds; null otherwise. */
  kept<T>(grantKey: string, key: string): Settled<T> | null {
    if (this.#retired || grantKey !== this.grantKey) return null;
    return (this.#answers.get(key) as Settled<T> | undefined) ?? null;
  }

  /** How many refusals the store has heard: a read notes it as it begins. */
  get epoch(): number {
    return this.#epoch;
  }

  /**
   * Offer a published state of the read named `key`, begun when the store's
   * `epoch` was `since`: an answer to a read begun before a refusal is not kept.
   */
  keep<T>(key: string, state: ReadState<T>, since = this.#epoch): void {
    if (this.#retired || state.grantKey !== this.grantKey) return;
    if (state.outcome === 'denied') {
      // The grant moved under the tab: nothing kept or drawn from before stands.
      this.#epoch += 1;
      this.#answers.clear();
      // Once per key until it answers again: the first refusal already withdrew every
      // mounted read, and a page that mounts the refused read again when a sibling
      // reloads (the board under its vocabulary) would otherwise read in a loop. A
      // read begun before this refusal may still be drawn, but `since` keeps it out.
      if (this.#refused.has(key)) return;
      this.#refused.add(key);
      for (const withdraw of this.#withdrawers) withdraw();
    } else if (state.outcome === 'unavailable') this.#answers.delete(key);
    else if (state.outcome !== 'loading' && since === this.#epoch) {
      this.#refused.delete(key);
      this.#answers.delete(key);
      this.#answers.set(key, state);
      const oldest = this.#answers.keys().next();
      if (this.#answers.size > KEPT_ANSWERS_MAX && oldest.done !== true)
        this.#answers.delete(oldest.value);
    }
  }

  /** Hear every refusal, to withdraw a mounted kept read, until the returned function is called. */
  onRefusal(withdraw: () => void): () => void {
    this.#withdrawers.add(withdraw);
    return () => {
      this.#withdrawers.delete(withdraw);
    };
  }

  /** Forget every answer and keep nothing more: the grant has been left. */
  empty(): void {
    this.#retired = true;
    this.#answers.clear();
    this.#withdrawers.clear();
    this.#refused.clear();
  }
}

/** The store of the grant the application renders under; null where none is held. */
export const KeptReadsContext = createContext<KeptReads | null>(null);

/**
 * The store for `grantKey` under the provider session `sessionId`. A changed
 * key, or a new session for the same key (signing in again, a step-up), empties
 * and retires the held store in this render, before anything under it renders,
 * and holds a new one.
 */
export function useKeptReads(grantKey: string, sessionId?: string): KeptReads {
  const held = useRef<{ readonly store: KeptReads; readonly sessionId: string | undefined } | null>(
    null,
  );
  if (held.current?.store.grantKey !== grantKey || held.current.sessionId !== sessionId) {
    held.current?.store.empty();
    held.current = { store: new KeptReads(grantKey), sessionId };
  }
  return held.current.store;
}

/**
 * A read's part in the store (`useRead`'s `keep`). `seed` is the kept answer
 * the screen's first render draws, settled as it was kept. `from` is the
 * answer each projection opens with, looked up again in the store held now,
 * so an effect run again (StrictMode, a new grant) finds what is kept for its
 * own grant, or nothing. `keeper` binds the store the effect run or read
 * belongs to (a later store is another grant's): `keep` offers every published
 * state before the render that draws it, with the `epoch` its read began at,
 * and every refusal or outage no projection drew (`keepBreak`); `onRefusal` hears a refusal
 * of any kept read under the grant.
 */
export function useKept<T>(grantKey: string, key: string | undefined) {
  const store = useContext(KeptReadsContext);
  const current = useRef(store);
  current.current = store;
  const look = (held: KeptReads | null, under: string): Settled<T> | null =>
    key === undefined ? null : (held?.kept<T>(under, key) ?? null);
  const [seed] = useState(() => look(store, grantKey));
  return {
    seed,
    /** The grant's and session's store this render: a new one marks a new reader (`reader.ts`). */
    store,
    from: (under: string): Settled<T> | undefined => look(current.current, under) ?? undefined,
    keeper: () => {
      const held = key === undefined ? null : current.current;
      return {
        keep: (state: ReadState<T>, since?: number) => {
          if (key !== undefined) held?.keep(key, state, since);
        },
        epoch: () => held?.epoch ?? 0,
        /** A refusal empties the grant's kept answers; an outage drops the answer it followed. */
        keepBreak: (result: CallResult<T>, readKey: string) => {
          if (key === undefined) return;
          const grant = { value: null, grantKey: readKey };
          if (isRefusal(result))
            held?.keep(key, { ...grant, outcome: 'denied', refusal: result, because: null });
          else if (isUnavailable(result))
            held?.keep(key, {
              ...grant,
              outcome: 'unavailable',
              refusal: null,
              because: result.because,
            });
        },
        onRefusal: (withdraw: () => void) => held?.onRefusal(withdraw) ?? (() => {}),
      };
    },
  };
}
