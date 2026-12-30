// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Recording a ready step's result from the onboarding page (#4238): who is offered it, what is sent,
// and what becomes of the words when no answer comes or somebody else closed the step. A server
// stand-in answers; the command's own cases are under `tests/onboarding/`.

import { afterEach, describe, expect, it } from 'vitest';
import type { OnboardingReadResult } from '../../packages/core-wire/src/index.ts';
import { ONBOARDING } from '../visual/made-up-onboarding.ts';
import type { Mounted } from './mount.tsx';
import {
  callHeld,
  closePages,
  landed,
  open,
  outage,
  stored,
  text,
  withCall,
} from './onboarding-page.tsx';

const STEPS = ONBOARDING.onboarding.steps;
const CALL = '[data-step="kickoff-call"]';
const FORM = `${CALL} [data-step-form]`;
const MINE: OnboardingReadResult = { ...ONBOARDING, mayRecord: true };
const HELD: OnboardingReadResult = { ...callHeld(), mayRecord: true };
const typeResult = async (page: Mounted, words: string) => {
  await page.click(`${CALL} [data-step-record] button`);
  await page.type(`${FORM} textarea`, words);
};
const box = (page: Mounted): HTMLTextAreaElement | null => {
  const found = page.find(`${FORM} textarea`);
  return found instanceof HTMLTextAreaElement ? found : null;
};

afterEach(closePages);

describe('recording a step’s result on the page', () => {
  it('a ready step takes a result: it is sent for its task, and the step shows it', async () => {
    let now = MINE;
    const { page, results } = await open(
      () => now,
      () => {
        now = HELD;
        return stored('t-kickoff-call');
      },
    );
    // The one ready step alone: a waiting or a done one takes none.
    expect(page.all('[data-step-record]')).toHaveLength(1);
    await page.click(`${CALL} [data-step-record] button`);
    await page.click(`${FORM} button`);
    expect(results()).toHaveLength(0);
    await page.type(`${FORM} textarea`, '  Call held ');
    await page.click(`${FORM} button`);
    await landed();
    expect(results().map((each) => each.body)).toEqual([
      {
        recordId: 't-kickoff-call',
        outcome: 'done',
        result: 'Call held',
        operationId: expect.any(String),
      },
    ]);
    expect(text(page, `${CALL} [data-step-result]`)).toBe('Call held');
    expect(page.find('[data-step-form], [data-step-unsaved]')).toBeNull();
  });

  it('a step somebody else closed first keeps the words that were not saved', async () => {
    let now = MINE;
    const { page, changed } = await open(() => now);
    await typeResult(page, 'My own notes of the call');
    now = HELD;
    await changed();
    expect(page.all(FORM)).toHaveLength(0);
    expect(text(page, '[data-step-unsaved]')).toContain('My own notes of the call');
    await page.click('[data-step-unsaved] button');
    expect(page.find('[data-step-unsaved]')).toBeNull();
  });
});

describe('who is offered a step’s result, and what the form says first', () => {
  it('nobody else is offered it, nor anybody on an onboarding that stopped', async () => {
    const reader = await open();
    expect(reader.page.find('[data-step-record]')).toBeNull();
    const stopped = await open(() => ({
      ...MINE,
      onboarding: { ...ONBOARDING.onboarding, state: 'stopped' },
    }));
    expect(stopped.page.all('[data-step]')).toHaveLength(STEPS.length);
    expect(stopped.page.find('[data-step-record]')).toBeNull();
  });

  it('after one failure the form says the next one stops the onboarding', async () => {
    const failedOnce: OnboardingReadResult = {
      ...MINE,
      onboarding: {
        ...ONBOARDING.onboarding,
        steps: withCall({ failures: 1, result: 'Nobody picked up' }),
      },
    };
    const first = await open(() => MINE);
    await typeResult(first.page, 'x');
    expect(first.page.find('[data-step-last-try]')).toBeNull();
    const second = await open(() => failedOnce);
    await typeResult(second.page, 'x');
    expect(second.page.find('[data-step-last-try]')).not.toBeNull();
  });
});

describe('a step’s result that got no answer', () => {
  it('a failure that got no answer goes again word for word, so it is never counted twice', async () => {
    let read: () => unknown = () => MINE;
    let answer = outage;
    const { page, results, changed } = await open(
      () => read(),
      () => answer(),
    );
    await typeResult(page, 'Nobody picked up');
    await page.click(`${FORM} button:nth-of-type(2)`);
    await landed();
    expect(results()[0]?.body['outcome']).toBe('failed');
    expect(box(page)?.readOnly).toBe(true);
    // Neither a refresh nor a failed read loses it.
    await changed();
    read = outage;
    await changed();
    expect(page.all(FORM)).toHaveLength(0);
    read = () => MINE;
    await page.click('[data-outcome="unavailable"] button');
    await landed();
    expect(box(page)?.value).toBe('Nobody picked up');
    answer = () => stored('t-kickoff-call');
    await page.click(`${FORM} button`);
    await landed();
    expect(results()).toHaveLength(2);
    expect(results()[1]?.body).toEqual(results()[0]?.body);
    expect(page.all(FORM)).toHaveLength(0);
  });
});
