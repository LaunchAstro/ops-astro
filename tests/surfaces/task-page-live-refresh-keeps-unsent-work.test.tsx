// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
/* oxlint-disable no-array-callback-reference, require-await -- Sol's proof, kept as written */
import { act } from 'react';
import { expect, it } from 'vitest';
import type { Mounted } from './mount.tsx';
import { open, tick, until } from './task-reread-fixture.tsx';

const inputValue = (page: Mounted, selector: string): string => {
  const input = page.find(selector);
  if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) {
    throw new Error(`missing input ${selector}`);
  }
  return input.value;
};

// Sol OW-085.2 criterion 5, retitled by what it proves; its body is Sol's.
it('a live task refresh preserves an unsent subtask title', async () => {
  const { api, page } = await open();
  await page.type('[data-step-add]', 'Unsent child task');
  await act(async () => {
    api.invalidate();
  });
  await until(() => page.find('[data-revision="2"]') !== null);
  expect(inputValue(page, '[data-step-add]')).toBe('Unsent child task');
});

// Sol OW-085.2 criterion 5, retitled by what it proves; its body is Sol's.
it('a live task refresh preserves an unsent comment edit', async () => {
  const { api, page } = await open();
  await page.click('[data-comment-id="comment-1"] [data-comment-act="edit"]');
  await page.type('[data-comment-edit]', 'My unsent replacement');
  await act(async () => {
    api.invalidate();
  });
  await until(() => page.find('[data-revision="2"]') !== null);
  expect(inputValue(page, '[data-comment-edit]')).toBe('My unsent replacement');
});

// Sol OW-085.3 criterion 5, retitled by what it proves; its body is Sol's.
it('a subtask create response cannot erase text typed for the next subtask', async () => {
  const { api, page } = await open();
  // Hold the page mounted during the write's reread to isolate the settlement
  // bug from the separate live-refresh draft loss proved above.
  await page.type('#task-title', 'Unsaved parent title');
  await page.type('[data-step-add]', 'First child');
  const box = page.find('[data-step-add]');
  if (!(box instanceof HTMLInputElement)) throw new Error('missing add box');
  await act(async () => {
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(api.creates()).toBe(1);
  await page.type('[data-step-add]', 'Second child, still unsent');
  expect(inputValue(page, '[data-step-add]')).toBe('Second child, still unsent');
  await act(async () => {
    api.finish();
  });
  await tick();
  expect(inputValue(page, '[data-step-add]')).toBe('Second child, still unsent');
});
