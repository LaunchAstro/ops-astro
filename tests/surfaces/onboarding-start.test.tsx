// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Starting a client's onboarding from its page (#4236): what a press sends, what the page draws
// after it, and a press that got no answer, a refusal or a second one. A server stand-in answers;
// the command's own cases are under `tests/onboarding/`.

import { afterEach, describe, expect, it } from 'vitest';
import type { OnboardingReadResult } from '../../packages/core-wire/src/index.ts';
import { HARBOUR } from '../visual/made-up-access.ts';
import { NOT_STARTED, ONBOARDING } from '../visual/made-up-onboarding.ts';
import { closePages, landed, open, outage, refusedAs, stored, text } from './onboarding-page.tsx';

const BUTTON = '[data-onboarding-start] button[type="submit"]';
const STEPS = ONBOARDING.onboarding.steps;

const notStarted = (): OnboardingReadResult => NOT_STARTED;

afterEach(closePages);

describe('starting an onboarding from the page', () => {
  it('the chosen template is sent for this client, and its steps are drawn without a reload', async () => {
    let now: OnboardingReadResult = NOT_STARTED;
    const { page, starts } = await open(
      () => now,
      () => {
        now = ONBOARDING;
        return stored(HARBOUR.clientId);
      },
    );
    expect(page.all('#onboarding-template option').map((one) => one.textContent)).toEqual([
      'New client onboarding, version 1',
      'Site only, version 2',
    ]);
    expect(text(page, '[data-onboarding-lays-out]')).toBe(
      'Makes 4 tasks on this client: Kick-off, Access.',
    );
    await page.choose('#onboarding-template', 'site-only');
    expect(text(page, '[data-onboarding-lays-out]')).toBe('Makes 1 task on this client: Site.');
    await page.click(BUTTON);
    await landed();
    expect(starts()).toHaveLength(1);
    expect(starts()[0]?.body).toEqual({
      clientId: HARBOUR.clientId,
      templateKey: 'site-only',
      operationId: expect.any(String),
    });
    expect(page.all('[data-step]')).toHaveLength(STEPS.length);
    expect(page.find('[data-onboarding-start]')).toBeNull();
  });

  it('another client never gets the last one’s choice or its refusal', async () => {
    const { page, screen } = await open(() => NOT_STARTED);
    await page.choose('#onboarding-template', 'site-only');
    await page.click(BUTTON);
    await landed();
    await page.render(screen('c-another'));
    await landed();
    expect(page.find('[role="alert"]')).toBeNull();
    expect(text(page, '[data-onboarding-lays-out]')).toContain('Kick-off');
  });
});

describe('a start with no answer, or one somebody else made first', () => {
  it('a press with no answer keeps its choice and its id, through a failed read too', async () => {
    let read: () => unknown = notStarted;
    let begin = outage;
    const { page, starts, changed } = await open(
      () => read(),
      () => begin(),
    );
    await page.choose('#onboarding-template', 'site-only');
    await page.click(BUTTON);
    await landed();
    expect(page.find('[data-onboarding-start] [role="alert"]')).not.toBeNull();
    read = outage;
    await changed();
    expect(page.find('[data-onboarding-start]')).toBeNull();
    read = notStarted;
    await page.click('[data-outcome="unavailable"] button');
    await landed();
    begin = () => stored(HARBOUR.clientId);
    await page.click(BUTTON);
    await landed();
    const [first, second] = starts().map((each) => each.body);
    expect(starts()).toHaveLength(2);
    expect(second).toEqual(first);
    expect(second?.['templateKey']).toBe('site-only');
  });

  it('someone else started it first: the refusal reads the page again and draws theirs', async () => {
    let now: OnboardingReadResult = NOT_STARTED;
    const { page, starts } = await open(
      () => now,
      () => {
        now = ONBOARDING;
        return refusedAs('TRANSITION_NOT_PERMITTED', 409);
      },
    );
    await page.click(BUTTON);
    await landed();
    expect(starts()).toHaveLength(1);
    expect(page.all('[data-step]')).toHaveLength(STEPS.length);
  });
});

describe('a second press of the start', () => {
  it('a press while one is in flight sends no second start, and a refused person cannot press again', async () => {
    const waiting: ((response: Response) => void)[] = [];
    const { page, starts } = await open(
      () => NOT_STARTED,
      () =>
        new Promise<Response>((resolve) => {
          waiting.push(resolve);
        }),
    );
    await page.click(BUTTON);
    await page.click(BUTTON);
    expect(text(page, BUTTON)).toBe('Starting…');
    waiting[0]?.(refusedAs('SCOPE_NOT_GRANTED', 403));
    await landed();
    await page.click(BUTTON);
    await landed();
    expect(starts()).toHaveLength(1);
    expect(page.find('[data-onboarding-start] [role="alert"]')).not.toBeNull();
  });
});
