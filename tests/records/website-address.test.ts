// SPDX-License-Identifier: AGPL-3.0-only
//
// The address splitter behind the website form's locations offer reads any text a client saved
// in their brand voice answers, so its cost must stay small whatever that text is: a run of
// unit or shop words, or a very long entry, is worked through in a moment and left as written,
// while an ordinary entry still splits. Pure: no database. Every address is made up.

import { describe, expect, it } from 'vitest';
import { auAddresses } from '../../packages/core-records/src/voice/website-address.ts';

const timed = <T>(work: () => T): { readonly value: T; readonly ms: number } => {
  const started = performance.now();
  const value = work();
  return { value, ms: performance.now() - started };
};

describe('the address splitter behind the locations offer', () => {
  it('still splits an ordinary entry into its street and place', () => {
    expect(auAddresses('Unit 4, 12 Example Lane, Elm Creek QLD 4999')).toEqual([
      { name: '', street: 'Unit 4, 12 Example Lane', place: 'Elm Creek QLD 4999' },
    ]);
    expect(auAddresses('12 Example Lane, Elm Creek QLD 4999; '.repeat(10))).toHaveLength(10);
  });

  it('works through a run of unit words in a moment and leaves it as written', () => {
    const { value, ms } = timed(() => auAddresses(`${'unit a, '.repeat(25)}x, Elm Creek QLD 4999`));
    expect(value).toBeUndefined();
    expect(ms).toBeLessThan(250);
  });

  it('leaves a very long entry as written, in a moment', () => {
    expect(auAddresses('12 Example Lane, Elm Creek QLD 4999; '.repeat(11))).toBeUndefined();
    // Counted as saved, before spaces are folded: padding does not bring an entry under the limit.
    expect(auAddresses(`12${' '.repeat(410)}Example Lane, Elm Creek QLD 4999`)).toBeUndefined();
    const { value, ms } = timed(() => auAddresses(', '.repeat(10_000)));
    expect(value).toBeUndefined();
    expect(ms).toBeLessThan(250);
  });
});
