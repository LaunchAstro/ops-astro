// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Restarting an onboarding that stopped after two failures, from its page (#4239). A server
// stand-in answers; the command's own cases are under `tests/onboarding/`.

import { afterEach, describe, expect, it } from 'vitest';
import type { OnboardingReadResult } from '../../packages/core-wire/src/index.ts';
import { ONBOARDING } from '../visual/made-up-onboarding.ts';
import { closePages, landed, open, stored, text, withCall } from './onboarding-page.tsx';

const BUTTON = '[data-step="kickoff-call"] [data-step-restart] button';
const STOPPED: OnboardingReadResult = {
  ...ONBOARDING,
  mayRestart: true,
  onboarding: {
    ...ONBOARDING.onboarding,
    state: 'stopped',
    steps: withCall({
      state: 'stopped',
      failures: 2,
      ownerPersonId: null,
      result: 'No answer',
    }),
  },
};

afterEach(closePages);

describe('restarting an onboarding that stopped', () => {
  it('the step that stopped it restarts it, and the page shows it under way', async () => {
    let now = STOPPED;
    const { page, restarts } = await open(
      () => now,
      () => {
        now = { ...ONBOARDING, mayRecord: true };
        return stored('t-kickoff-call');
      },
    );
    expect(page.all('[data-step-restart]')).toHaveLength(1);
    await page.click(BUTTON);
    await landed();
    expect(restarts().map((each) => each.body)).toEqual([
      { recordId: 't-kickoff-call', operationId: expect.any(String) },
    ]);
    expect(text(page, '[data-onboarding-state]')).toBe('Under way');
    expect(page.find('[data-step-restart]')).toBeNull();
    expect(page.find('[data-step="kickoff-call"] [data-step-record]')).not.toBeNull();
  });

  it('somebody without the right is not offered it, and an outage says so and leaves the button', async () => {
    const reader = await open(() => ({ ...STOPPED, mayRestart: false }));
    expect(reader.page.find('[data-step-restart]')).toBeNull();
    const { page } = await open(() => STOPPED);
    await page.click(BUTTON);
    await landed();
    expect(page.find('[data-step-restart] [role="alert"]')).not.toBeNull();
    expect(page.all(BUTTON)[0]?.hasAttribute('disabled')).toBe(false);
  });
});
