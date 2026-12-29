// SPDX-License-Identifier: AGPL-3.0-only
//
// What one run of the named page capture draws (mp-1-1-tokens.test.tsx): every
// built page at three widths. `harness-capture-needs-browser.test.ts` only asks
// whether that capture is recognised, and two more proofs start it again, so the
// run it starts draws one page at one width, light and dark, with the same checks.

import { expect } from 'vitest';
import { builtPages } from './report.ts';

const SAMPLE = process.env['NAMED_CAPTURE_SAMPLE'] === '1';
const SAMPLE_PAGES = ['agency:projects-board'];

/** The environment of a run that draws the sample, with `temp` as its temp folder. */
export const sampled = (temp: string): NodeJS.ProcessEnv => ({
  ...process.env,
  TMPDIR: temp,
  NAMED_CAPTURE_SAMPLE: '1',
});

/** The pages and widths this run draws. */
export const drawn = (): { readonly pages: readonly string[]; readonly widths: number[] } =>
  SAMPLE
    ? { pages: SAMPLE_PAGES, widths: [1480] }
    : { pages: builtPages(), widths: [1480, 900, 390] };

/** Fails in a run that draws the sample: only the runs started by proofs may. */
export function drawsEveryPage(): void {
  expect(SAMPLE, 'NAMED_CAPTURE_SAMPLE belongs to the runs started by proofs').toBe(false);
  expect(builtPages()).toEqual(expect.arrayContaining(SAMPLE_PAGES));
  expect(drawn().pages).toEqual(builtPages());
  expect(builtPages().length).toBeGreaterThan(SAMPLE_PAGES.length);
}
