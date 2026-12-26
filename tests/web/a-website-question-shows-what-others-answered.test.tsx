// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// How the website form shows what others answered (#3356): the other answer to a choice reads in
// words, its question stays although that answer would hide it, and an offer from a brand voice
// answer given since appears without a reload.

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Mounted } from '../surfaces/mount.tsx';
import { OPEN, PHONE, boxOf, codeOf, form, said, wait } from './website-form-support.tsx';

/** The lines of one of the two answers a question asks about. */
const words = (page: Mounted, code: string, whose: 'mine' | 'other') =>
  page
    .all(`[data-website-changed="${code}"] [data-website-${whose}] p`)
    .map((line) => line.textContent);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});
afterEach(() => {
  vi.useRealTimers();
  sessionStorage.clear();
});

it('a question asked about stays on the page though a colleague’s answer hides it', async () => {
  const { api, page, read } = await form();
  const state = codeOf('w-start-site-state');
  const address = codeOf('w-start-current-url');
  const box = `[data-question="${address}"] input`;
  const [fresh, replacing] = ['opt_08e512b65da7', 'opt_b7a52109f95a'];
  api.elsewhere({ [state]: said(replacing) });
  await read();
  await page.click('[data-website-section="start"] button');
  await wait(0);
  await page.type(box, 'mine.example');
  api.elsewhere({ [state]: said(fresh), [address]: said('') });
  await read();
  expect(words(page, address, 'mine')).toEqual(['mine.example']);
  expect(words(page, address, 'other')).toEqual(['No answer']);
  await page.click('[data-website-take] button');
  await wait(0);
  expect(page.all(box)).toEqual([]);
  expect(api.sent).toEqual([]);
});

it('both answers read in words: options by name, rows by column, follow-up and note', async () => {
  const { api, page, read } = await form();
  const booking = codeOf('w-facts-booking');
  const hours = codeOf('w-facts-hours-mon');
  api.elsewhere({ [hours]: said(['Opens: 9am\nCloses: 5pm']) });
  await read();
  await page.click(OPEN);
  await wait(0);
  await page.type(`[data-question="${hours}"] input`, '8am');
  await page.click(`[data-question="${booking}"] [aria-label="Add a note"]`);
  await page.type(`[data-question="${booking}"] [data-voice-note] textarea`, 'My note');
  api.elsewhere({
    [hours]: said(['Opens: 10am\nCloses: 4pm', 'Opens: 6pm\nCloses: ']),
    [booking]: { main: 'opt_f3083ffc8b72', followup: 'Made-up words', note: 'Ring first' },
  });
  await read();
  expect(words(page, hours, 'mine')).toEqual(['Opens: 8am, Closes: 5pm']);
  expect(words(page, hours, 'other')).toEqual(['Opens: 10am, Closes: 4pm', 'Opens: 6pm']);
  expect(words(page, booking, 'mine')).toEqual(['Online booking system', 'Note: My note']);
  expect(words(page, booking, 'other')).toEqual([
    'By phone',
    'Which system, and what is your booking link?: Made-up words',
    'Note: Ring first',
  ]);
});

it('an offer from a brand voice answer given since appears without a reload', async () => {
  const { api, page, read } = await form();
  api.elsewhere({ [PHONE]: said('') });
  await read();
  await page.click(OPEN);
  await wait(0);
  expect(page.find('[data-website-offer]')).toBeNull();
  const value = said('07 5555 0303');
  api.state.offers = {
    [PHONE]: { code: PHONE, from: ['brand_voice'], text: '07 5555 0303', value },
  };
  await read();
  await page.click('[data-website-offer] button');
  await wait(700);
  expect(boxOf(page)).toBe('07 5555 0303');
  expect(api.state.answers[PHONE]?.main).toBe('07 5555 0303');
});
