// SPDX-License-Identifier: AGPL-3.0-only
//
// Whether an edited message still names a person (#4061): their whole name after
// the at-sign, never the start of somebody else's.

import { expect, it } from 'vitest';
import { stillNames } from '../../packages/core-records/src/inbox/edited-mentions.ts';

it.each([
  ['look, @Ada', 'Ada', true],
  ['@Ada: look', 'Ada', true],
  ['@Adam, look', 'Ada', false],
  ['@Adam and @Ada', 'Ada', true],
  ['@Ada2', 'Ada', false],
  ['@Adaé', 'Ada', false],
  ['Ada, look', 'Ada', false],
  ['@Ada Synthetic', 'Ada Synthetic', true],
  ['@Ada', 'Ada Synthetic', false],
  ['', 'Ada', false],
] as const)('%j names %j: %s', (words, name, still) => {
  expect(stillNames(words, name)).toBe(still);
});
