// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// A decision held for a step-up code is not sent once the task's decide
// controls have closed (catalogue #584).
//
// Approve on one gate in the Agent pane asks for a code, and the page is held
// open under the prompt. Meanwhile a decision on another gate in the proposals
// is refused for want of the grant, which closes every decide control on the
// task rather than asking again on the reader's behalf. The code entered after
// that must not send the held decision, nor may a code that passed before
// then once the new sign-in lands. A prompt held for another command,
// a top-up at a budget stop, is not a decision and stays open; a top-up
// started while a passed decision waits on the new sign-in replaces it.

import { act } from 'react';
import { expect, it } from 'vitest';
import { tick } from './task-page-fixture.tsx';
import {
  NOT_GRANTED,
  STEP_UP,
  refuseOtherGate,
  server,
  stepUpPage,
} from './two-gate-step-up-page.tsx';

it('a code entered after the decide controls closed does not send the held decision', async () => {
  const api = server([STEP_UP, NOT_GRANTED]);
  const page = await stepUpPage(api);
  try {
    await page.click('[data-gate-action="approve"]');
    await tick();
    expect(page.find('[data-step-up="prompt"]')).not.toBeNull();

    // The Agent pane draws the first proposal's gate; the proposals decide on the other.
    expect(api.decided).toEqual(['g-1']);
    await refuseOtherGate(page);
    expect(api.decided).toEqual(['g-1', 'g-2']);

    if (page.find('[data-step-up="code"]') !== null) {
      await page.type('[data-step-up="code"]', '123456');
      await page.click('[data-step-up="confirm"]');
    }
    await tick();
    await tick();
    expect(api.decided, 'the held decision on g-1 must not go out once decide is closed').toEqual([
      'g-1',
      'g-2',
    ]);
    expect(page.find('[data-step-up="prompt"]')).toBeNull();
  } finally {
    await page.unmount();
  }
});

it('a code passed before the decide controls closed sends nothing once the new sign-in lands', async () => {
  const api = server([STEP_UP, NOT_GRANTED]);
  let land: (() => void) | undefined;
  const page = await stepUpPage(
    api,
    new Promise((resolve) => {
      land = resolve;
    }),
  );
  try {
    await page.click('[data-gate-action="approve"]');
    await tick();
    await page.type('[data-step-up="code"]', '123456');
    await page.click('[data-step-up="confirm"]');
    await tick();
    expect(page.find('[data-step-up="prompt"]')).toBeNull();
    expect(api.decided).toEqual(['g-1']);

    await refuseOtherGate(page);
    land?.();
    await tick();
    await tick();
    expect(api.decided, 'the held decision on g-1 must not go out once decide is closed').toEqual([
      'g-1',
      'g-2',
    ]);
  } finally {
    await page.unmount();
  }
});

it('a closed refusal and the new sign-in landing in one render send no held decision', async () => {
  let release: (() => void) | undefined;
  const heldRefusal = (): Promise<Response> =>
    new Promise((resolve) => {
      release = () => {
        resolve(NOT_GRANTED());
      };
    });
  const api = server([STEP_UP, heldRefusal]);
  let land: (() => void) | undefined;
  const page = await stepUpPage(
    api,
    new Promise((resolve) => {
      land = resolve;
    }),
  );
  try {
    await page.click('[data-gate-action="approve"]');
    await tick();
    await page.type('[data-step-up="code"]', '123456');
    await page.click('[data-step-up="confirm"]');
    await tick();
    await page.click('[data-proposals="list"] > :last-child [data-decide="approve"]');
    await tick();
    expect(api.decided).toEqual(['g-1', 'g-2']);

    await act(async () => {
      release?.();
      land?.();
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });
    await tick();
    expect(page.find('[data-agent="gate-actions"] [data-gate="closed"]')).not.toBeNull();
    expect(api.decided, 'the held decision on g-1 must not go out once decide is closed').toEqual([
      'g-1',
      'g-2',
    ]);
  } finally {
    await page.unmount();
  }
});

it('a decision whose code passed is dropped by a later top-up, whose prompt then outlasts a closed refusal', async () => {
  const api = server([STEP_UP, NOT_GRANTED], [STEP_UP]);
  let land: (() => void) | undefined;
  const page = await stepUpPage(
    api,
    new Promise((resolve) => {
      land = resolve;
    }),
  );
  try {
    await page.click('[data-gate-action="approve"]');
    await tick();
    await page.type('[data-step-up="code"]', '123456');
    await page.click('[data-step-up="confirm"]');
    await tick();
    expect(api.decided).toEqual(['g-1']);

    await page.type('[data-section="agent"] [data-stop="amount"]', '2.50');
    await page.click('[data-section="agent"] [data-stop="top-up"]');
    await tick();
    expect(api.toppedUp()).toBe(1);
    land?.();
    await tick();
    expect(api.decided, 'the decision the top-up replaced must not go out behind it').toEqual([
      'g-1',
    ]);

    await refuseOtherGate(page);
    expect(api.decided).toEqual(['g-1', 'g-2']);
    expect(
      page.find('[data-step-up="prompt"]'),
      'the top-up still waits on its code',
    ).not.toBeNull();
  } finally {
    await page.unmount();
  }
});

it('a top-up held for a code keeps its prompt when the decide controls close', async () => {
  const api = server([NOT_GRANTED], [STEP_UP]);
  const page = await stepUpPage(api);
  try {
    await page.type('[data-section="agent"] [data-stop="amount"]', '2.50');
    await page.click('[data-section="agent"] [data-stop="top-up"]');
    await tick();
    expect(api.toppedUp()).toBe(1);
    expect(page.find('[data-step-up="prompt"]')).not.toBeNull();

    await refuseOtherGate(page);
    expect(page.find('[data-step-up="prompt"]')).not.toBeNull();

    await page.type('[data-step-up="code"]', '123456');
    await page.click('[data-step-up="confirm"]');
    await tick();
    await tick();
    expect(api.toppedUp(), 'the held top-up goes once more on the stepped-up sign-in').toBe(2);
  } finally {
    await page.unmount();
  }
});
