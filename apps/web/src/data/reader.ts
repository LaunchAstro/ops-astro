// SPDX-License-Identifier: AGPL-3.0-only
//
// Who a read is read for (`use-read.ts`): its grant key, its provider session
// and the caller's dependencies, as one list compared the way React compares
// an effect's. The session is marked by the kept store the app shell holds
// (`kept-reads.ts`), which it replaces whenever the grant key or the provider
// session changes (#2616), so a new session is a new reader even for a read
// whose dependencies name no client (#2634).
//
// A reader whose session alone changed (the same grant key, so the same person
// and business, and the same dependencies) reads again as a reread does: its
// last answer stays drawn as `previous` while the new session's read is in
// flight, so a page kept under a reread (an open step-up prompt, a draft)
// stays mounted, and the new answer replaces it. A changed grant key or
// dependency carries nothing: another person's, business's or scope's answer
// is never drawn (#2630).

import type { ReadState } from './authorised-read.ts';

/** The reader a read is for: the grant key, the session's kept store and the dependencies. */
export const readerOf = (
  grantKey: string,
  session: unknown,
  deps: readonly unknown[],
): readonly unknown[] => [grantKey, session, ...deps];

/** Whether two readers match, compared the way React compares an effect's dependencies. */
export function same(built: readonly unknown[], reader: readonly unknown[]): boolean {
  return built.length === reader.length && reader.every((each, at) => Object.is(each, built[at]));
}

/** Whether only the session differs: the grant key and every dependency are the same. */
function sessionOnly(built: readonly unknown[], reader: readonly unknown[]): boolean {
  if (built.length !== reader.length || built.length < 2) return false;
  if (Object.is(built[1], reader[1])) return false;
  return reader.every((each, at) => at === 1 || Object.is(each, built[at]));
}

/** The answer a reread would keep drawn: settled, or a reread's own previous, of this grant. */
function answerOf<T>(held: ReadState<T>, grantKey: string): T | null {
  if (held.grantKey !== grantKey) return null;
  if (held.outcome === 'ready' || held.outcome === 'empty') return held.value;
  return held.outcome === 'loading' ? held.previous : null;
}

/**
 * What a change of reader carries: the last answer of the read in hand, when
 * only the session changed. An answer `held` from any other read (one the hook
 * has moved on from, whose successor's first state has not rendered) is not
 * the read in hand's, and carries nothing.
 */
export function carryOf<T>(
  held: ReadState<T>,
  grantKey: string,
  built: readonly unknown[],
  reader: readonly unknown[],
  inHand: { published(state: ReadState<T>): boolean } | null,
): T | null {
  if (!sessionOnly(built, reader) || inHand?.published(held) !== true) return null;
  return answerOf(held, grantKey);
}

/** A read in flight that keeps `previous` drawn, as a reread's `loading` does. */
export const rereading = <T>(previous: T, grantKey: string): ReadState<T> => ({
  outcome: 'loading',
  previous,
  refusal: null,
  because: null,
  grantKey,
});
