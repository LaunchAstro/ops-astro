// SPDX-License-Identifier: AGPL-3.0-only
// GHSA-wp8c-jm64-5g84: parse5 before 8.1.1 throws a RangeError on two low surrogates in a row,
// so a hostile page could stop the capture with an uncaught error instead of a reading.
import { expect, it } from 'vitest';
import { readDocument } from '../../packages/core-connectors/src/capture/page.ts';

it('reads a page holding two low surrogates in a row', () => {
  const reading = readDocument('<p>before\uDC00\uDC00after</p>');
  expect(reading).toMatchObject({ text: expect.stringContaining('before') });
});
