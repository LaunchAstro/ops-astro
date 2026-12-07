// SPDX-License-Identifier: AGPL-3.0-only
//
// #2634: what a session-only change carries (`reader.ts`). Only the answer the
// read in hand published, of this grant, when the session alone changed. An
// answer held from another read (a scope the hook has since moved on from,
// whose new read's first state had not rendered yet) is never carried into
// the new reader, whatever order React renders the two changes in.

import { expect, it } from 'vitest';
import { AuthorisedRead, type ReadState } from '../../apps/web/src/data/authorised-read.ts';
import { carryOf, readerOf } from '../../apps/web/src/data/reader.ts';

const ADA = 'alpha:ada@alpha.local:0';
const ready = (rows: string, grantKey = ADA): ReadState<string> => ({
  outcome: 'ready',
  value: rows,
  refusal: null,
  because: null,
  grantKey,
});
const read = (from: ReadState<string>): AuthorisedRead<string> =>
  new AuthorisedRead<string>({ grantKey: ADA, onState: () => {}, from });

const OLD = { session: 'sid-old' };
const NEW = { session: 'sid-new' };

it('carries the answer the read in hand published when only the session changed', () => {
  const held = ready('client-a rows');
  const inHand = read(held);
  const built = readerOf(ADA, OLD, ['client-a']);
  expect(carryOf(held, ADA, built, readerOf(ADA, NEW, ['client-a']), inHand)).toBe('client-a rows');
});

it('carries nothing held from another read than the one in hand', () => {
  // The hook moved to client B (its read in hand is B's) before B's first state rendered.
  const held = ready('client-a rows');
  const inHand = read(ready('client-b rows'));
  const built = readerOf(ADA, OLD, ['client-b']);
  expect(carryOf(held, ADA, built, readerOf(ADA, NEW, ['client-b']), inHand)).toBeNull();
  expect(carryOf(held, ADA, built, readerOf(ADA, NEW, ['client-b']), null)).toBeNull();
});

it('carries nothing when a dependency or the grant changed with the session', () => {
  const held = ready('client-a rows');
  const inHand = read(held);
  const built = readerOf(ADA, OLD, ['client-a']);
  expect(carryOf(held, ADA, built, readerOf(ADA, NEW, ['client-b']), inHand)).toBeNull();
  const MIA = 'alpha:mia@alpha.local:0';
  expect(carryOf(held, MIA, built, readerOf(MIA, NEW, ['client-a']), inHand)).toBeNull();
});
