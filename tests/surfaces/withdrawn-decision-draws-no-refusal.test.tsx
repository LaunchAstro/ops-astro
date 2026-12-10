// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// A decision withdrawn when the task's decide controls close draws nothing in
// the Agent pane: not the step-up refusal it was held under, nor the late
// answer of a resend, or of its first send, still out when it was withdrawn.
// A resend the server stored after all, or whose answer was lost, is read
// back, so the page never shows a stored decision undecided. A top-up sent
// after the decision is not withdrawn with it.

import { act } from 'react';
import { expect, it } from 'vitest';
import { refused, tick } from './task-page-fixture.tsx';
import type { Mounted } from './mount.tsx';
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

/** Approve in the Agent pane, refused for a code; the code passes and the resend goes out. */
async function resendOut(page: Mounted): Promise<void> {
  await page.click('[data-gate-action="approve"]');
  await tick();
  await page.type('[data-step-up="code"]', '123456');
  await page.click('[data-step-up="confirm"]');
  await tick();
}

it('a first send still out when the decide controls close opens no prompt and draws no refusal', async () => {
  const first = heldAnswer();
  const api = server([first.answer, NOT_GRANTED]);
  const page = await stepUpPage(api);
  try {
    await page.click('[data-gate-action="approve"]');
    await tick();
    expect(api.decided).toEqual(['g-1']);

    await refuseOtherGate(page);
    await act(async () => {
      first.release(STEP_UP());
      await Promise.resolve();
    });
    await tick();
    expect(
      page.find('[data-step-up="prompt"]'),
      'no code is asked for a withdrawn decision',
    ).toBeNull();
    expect(paneRefusal(page)).toBeNull();
    expect(api.decided).toEqual(['g-1', 'g-2']);
  } finally {
    await page.unmount();
  }
});

it('a withdrawn resend the server stored after all is read back and drawn decided, with no words', async () => {
  const resend = heldAnswer();
  const api = server([STEP_UP, resend.answer, NOT_GRANTED]);
  const page = await stepUpPage(api);
  try {
    await resendOut(page);
    await refuseOtherGate(page);
    expect(api.decided, 'the resend is still out as the controls close').toEqual([
      'g-1',
      'g-1',
      'g-2',
    ]);
    api.approve();
    await act(async () => {
      resend.release(done());
      await Promise.resolve();
    });
    await tick();
    expect(page.find('[data-section="agent"] [data-gate="decided"]')).not.toBeNull();
    expect(paneRefusal(page)).toBeNull();
  } finally {
    await page.unmount();
  }
});

it('a withdrawn resend whose answer is lost reads the task again, drawing no words', async () => {
  const resend = heldAnswer();
  const api = server([STEP_UP, resend.answer, NOT_GRANTED]);
  const page = await stepUpPage(api);
  try {
    await resendOut(page);
    await refuseOtherGate(page);
    expect(api.decided).toEqual(['g-1', 'g-1', 'g-2']);
    await tick();
    const reads = api.reads();
    await act(async () => {
      resend.lose();
      await Promise.resolve();
    });
    await tick();
    expect(api.reads(), 'a decision that may have stored is read back').toBeGreaterThan(reads);
    expect(paneRefusal(page)).toBeNull();
  } finally {
    await page.unmount();
  }
});

it('a top-up still out when the decide controls close, after a decision asked for a code, keeps its own prompt', async () => {
  const topUp = heldAnswer();
  const api = server([STEP_UP, NOT_GRANTED], [topUp.answer]);
  const page = await stepUpPage(api);
  try {
    await page.click('[data-gate-action="approve"]');
    await tick();
    expect(page.find('[data-step-up="prompt"]')).not.toBeNull();
    await page.type('[data-section="agent"] [data-stop="amount"]', '2.50');
    await page.click('[data-section="agent"] [data-stop="top-up"]');
    await tick();
    expect(api.toppedUp()).toBe(1);

    await refuseOtherGate(page);
    await act(async () => {
      topUp.release(STEP_UP());
      await Promise.resolve();
    });
    await tick();
    expect(page.find('[data-step-up="prompt"]'), 'the top-up waits on its code').not.toBeNull();
    await page.type('[data-step-up="code"]', '123456');
    await page.click('[data-step-up="confirm"]');
    await tick();
    await tick();
    expect(api.toppedUp(), 'the top-up goes once more on the stepped-up sign-in').toBe(2);
    expect(api.decided, 'the decision it replaced is never sent').toEqual(['g-1', 'g-2']);
  } finally {
    await page.unmount();
  }
});

it("a decision's own refusal that closes the decide controls is still drawn in the Agent pane", async () => {
  const api = server([NOT_GRANTED]);
  const page = await stepUpPage(api);
  try {
    await page.click('[data-gate-action="approve"]');
    await tick();
    expect(page.find('[data-agent="gate-actions"] [data-gate="closed"]')).not.toBeNull();
    expect(paneRefusal(page), 'the refusal that closed them says why').toContain(
      'SCOPE_NOT_GRANTED',
    );
    expect(api.decided).toEqual(['g-1']);
  } finally {
    await page.unmount();
  }
});
