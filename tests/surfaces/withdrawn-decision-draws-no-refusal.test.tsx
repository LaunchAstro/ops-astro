// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// A decision withdrawn when the task's decide controls close draws nothing in
// the Agent pane: not the step-up refusal it was held under, nor the late
// answer of a resend still out when it was withdrawn. A resend the server
// stored after all is read back, so the page never shows it undecided.

import { act } from 'react';
import { expect, it } from 'vitest';
import { refused, tick } from './task-page-fixture.tsx';
import {
  NOT_GRANTED,
  STEP_UP,
  done,
  heldAnswer,
  paneRefusal,
  refuseOtherGate,
  server,
  stepUpPage,
} from './two-gate-step-up-page.tsx';

it('a decision withdrawn by a closed refusal on the other gate leaves no step-up refusal in the Agent pane', async () => {
  const api = server([STEP_UP, NOT_GRANTED]);
  const page = await stepUpPage(api);
  try {
    await page.click('[data-gate-action="approve"]');
    await tick();
    expect(page.find('[data-step-up="prompt"]')).not.toBeNull();
    expect(paneRefusal(page)).toContain('STEP_UP_REQUIRED');

    await refuseOtherGate(page);
    await tick();
    expect(page.find('[data-step-up="prompt"]')).toBeNull();
    expect(paneRefusal(page), 'the withdrawn decision will never be sent').toBeNull();
    expect(api.decided).toEqual(['g-1', 'g-2']);
  } finally {
    await page.unmount();
  }
});

it('a resend still out when the decide controls close draws no late refusal', async () => {
  const resend = heldAnswer();
  const api = server([STEP_UP, resend.answer, NOT_GRANTED]);
  const page = await stepUpPage(api);
  try {
    await page.click('[data-gate-action="approve"]');
    await tick();
    await page.type('[data-step-up="code"]', '123456');
    await page.click('[data-step-up="confirm"]');
    await tick();
    expect(api.decided, 'the resend is out on the stepped-up sign-in').toEqual(['g-1', 'g-1']);

    await refuseOtherGate(page);
    expect(api.decided).toEqual(['g-1', 'g-1', 'g-2']);
    await act(async () => {
      resend.release(refused('VERSION_STALE', 409));
      await Promise.resolve();
    });
    await tick();
    expect(paneRefusal(page), 'the late answer of a withdrawn decision draws nothing').toBeNull();
    expect(page.find('[data-step-up="prompt"]')).toBeNull();
    expect(page.find('[data-agent="gate-actions"] [data-gate="closed"]')).not.toBeNull();
  } finally {
    await page.unmount();
  }
});

it('a withdrawn resend the server stored after all reads the task again, drawing no words', async () => {
  const resend = heldAnswer();
  const api = server([STEP_UP, resend.answer, NOT_GRANTED]);
  const page = await stepUpPage(api);
  try {
    await page.click('[data-gate-action="approve"]');
    await tick();
    await page.type('[data-step-up="code"]', '123456');
    await page.click('[data-step-up="confirm"]');
    await tick();
    await refuseOtherGate(page);
    await tick();
    const reads = api.reads();
    await act(async () => {
      resend.release(done());
      await Promise.resolve();
    });
    await tick();
    expect(api.reads(), 'a decision the server stored is read back').toBeGreaterThan(reads);
    expect(paneRefusal(page)).toBeNull();
  } finally {
    await page.unmount();
  }
});
