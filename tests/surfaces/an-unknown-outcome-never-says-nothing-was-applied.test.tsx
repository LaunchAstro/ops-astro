// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #3828: while the pane asks "What happened?", its staged output must not
// answer for the person. With an unknown outcome it says that nobody knows
// whether anything was applied; a run that only staged still says that
// nothing was.

import { afterEach, expect, it } from 'vitest';
import { lineage, pane, unmountAll, version } from './mp-6-1-agent-fixtures.tsx';

afterEach(unmountAll);

const v1 = version({ versionId: 'v-1', version: 1, runId: 'run-1' });
const ignore = (): void => {
  // The answer is not under test here.
};

it('says the outcome is not known, beside the question', async () => {
  const page = await pane({
    lineages: [
      lineage({
        versions: [v1],
        reservations: [
          {
            runId: 'run-1',
            state: 'held',
            heldMinor: 2_500,
            actualMinor: null,
            classifiedCause: null,
            lease: { state: 'released' },
            attempt: { id: 'att-1', state: 'liability_unknown', outcome: null },
          },
        ],
      }),
    ],
    onOutcome: ignore,
    onWriteOff: ignore,
  });
  expect(page.find('[data-agent="unknown-outcome"]')).not.toBeNull();
  const staged = page.find('[data-agent="staged"]')?.textContent ?? '';
  expect(staged).toContain('outcome unknown');
  expect(staged).toContain('It is not known whether any of this was applied.');
  expect(staged).not.toContain('nothing published');
  expect(staged).not.toContain('Nothing has been applied');
});

it('still says nothing was applied for a run that only staged', async () => {
  const page = await pane({ lineages: [lineage({ versions: [v1], reservations: [] })] });
  const staged = page.find('[data-agent="staged"]')?.textContent ?? '';
  expect(staged).toContain('nothing published');
  expect(staged).toContain('Nothing has been applied');
});
