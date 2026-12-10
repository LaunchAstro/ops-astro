// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest';
import { AssistantPanel } from '../../packages/ui/src/index.ts';
import { chat, drawer, heardOf, press, unmountAll } from './mp-7-11-drawer-fixtures.tsx';

afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
});

const INPUT = '[data-assistant="input"]';

it('keeps the same focused composer and caret through thirty seconds of background replies and model refreshes', async () => {
  vi.useFakeTimers();
  const page = await drawer();
  const input = page.host.querySelector(INPUT) as HTMLInputElement;
  await page.type(INPUT, 'Before after');
  input.focus();
  input.setSelectionRange(7, 7);
  let words = 'Before after';
  for (let second = 1; second <= 30; second += 1) {
    // These are the panel props its application updates as another tab answers
    // and a freshly read model offer lands. The selected tab stays the same.
    // eslint-disable-next-line no-await-in-loop -- each update follows the last dictated word
    await page.render(
      <AssistantPanel
        {...page.props}
        chats={[
          chat('1'),
          chat('2', {
            messages: [
              {
                id: 'reply',
                role: 'ai',
                body: `Reply ${String(second)}`,
                cites: [],
                writing: true,
              },
            ],
          }),
        ]}
        offer={{
          models: [{ id: 'claude-opus-5-5', label: `Opus ${String(second)}` }],
          waiting: null,
        }}
      />,
    );
    expect(page.host.querySelector(INPUT)).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(words.length - 'after'.length);
    expect(input.selectionEnd).toBe(input.selectionStart);
    expect(input.value).toBe(words);
    const at = input.selectionStart ?? 0;
    words = `${words.slice(0, at)}word ${words.slice(at)}`;
    // eslint-disable-next-line no-await-in-loop -- emulate successive native dictation edits
    await page.type(INPUT, words);
    input.setSelectionRange(words.length - 'after'.length, words.length - 'after'.length);
    vi.advanceTimersByTime(1_000);
  }
  expect(heardOf(page, 'send')).toStrictEqual([]);
});

it('leaves the composer focused when Escape is typed without sending or closing the panel', async () => {
  const page = await drawer();
  await page.type(INPUT, 'Dictated words');
  const input = page.host.querySelector(INPUT) as HTMLInputElement;
  input.focus();
  input.setSelectionRange(4, 4);
  await press(page, INPUT, 'Escape');
  expect(document.activeElement).toBe(input);
  expect(input.selectionStart).toBe(4);
  expect(input.value).toBe('Dictated words');
  expect(page.heard.calls).toStrictEqual([]);
});
