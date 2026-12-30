// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// A website answer still waiting to be saved never goes by itself over a different answer the
// page has since learned of (#3356): both are shown and the person chooses. Keeping theirs saves
// it once, under a new operation id; taking the other sends nothing. The same answer, or this
// page's own earlier one, asks nothing.

import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { takePendingWrites } from '../../apps/web/src/session/pending-writes.ts';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import type { Mounted } from '../surfaces/mount.tsx';
import {
  BOX,
  OPEN,
  PHONE,
  boxOf,
  codeOf,
  form,
  held,
  press,
  said,
  wait,
} from './website-form-support.tsx';

const EMAIL = codeOf('w-facts-public-email');
const DAYS = codeOf('w-facts-days');
const ALL = '[data-website-back] button';
const KEEP = '[data-website-keep] button';
const TAKE = '[data-website-take] button';
const asked = (page: Mounted, code = PHONE) =>
  page.find(`[data-website-changed="${code}"]`) !== null;
const mine = (page: Mounted) => page.find('[data-website-mine] p')?.textContent;
const other = (page: Mounted) => page.find('[data-website-other] p')?.textContent;

/** The person typed "Mine" as the reads failed, and a colleague saved "Theirs" meanwhile. */
async function choosing(theirs = 'Theirs') {
  const on = await form();
  await on.page.click(OPEN);
  await on.page.type(BOX, 'Mine');
  await on.drop();
  await wait(2_000);
  on.api.elsewhere({ [PHONE]: said(theirs) });
  await on.back();
  await wait(2_000);
  return on;
}
const signOut = async ({ api }: Awaited<ReturnType<typeof form>>): Promise<void> => {
  const writes = takePendingWrites(api.client);
  await act(async () => {
    await Promise.all(writes.map(async (write) => await write(new AbortController().signal)));
  });
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});
afterEach(() => {
  vi.useRealTimers();
  sessionStorage.clear();
});

it('a colleague’s newer answer during the outage: nothing goes by itself and both are shown', async () => {
  const { api, page, read } = await choosing();
  expect(boxOf(page)).toBe('Mine');
  expect(mine(page)).toBe('Mine');
  expect(other(page)).toBe('Theirs');
  await read();
  await wait(60_000);
  expect(api.sent).toEqual([]);
  expect(api.state.answers[PHONE]?.main).toBe('Theirs');
});

it('the same answer from a colleague asks nothing, ticks in another order included', async () => {
  const { api, page, drop, back } = await form();
  const [monday, tuesday] = WEBSITE_V1.questions.find(({ code }) => code === DAYS)!.options;
  expect(api.state.answers[DAYS]?.main, 'setup: Monday is ticked').toEqual([monday!.code]);
  await page.click(OPEN);
  await page.type(BOX, 'Same');
  await page.click(`[data-question="${DAYS}"] [data-option="${tuesday!.code}"] button`);
  await drop();
  api.elsewhere({ [PHONE]: said('Same'), [DAYS]: said([tuesday!.code, monday!.code]) });
  await back();
  await wait(700);
  expect(asked(page)).toBe(false);
  expect(asked(page, DAYS)).toBe(false);
  expect(api.state.answers[PHONE]?.main).toBe('Same');
  expect(api.state.answers[DAYS]?.main).toHaveLength(2);
});

it('keeping my answer saves it once, over the colleague’s', async () => {
  const { api, page, read } = await choosing();
  await page.click(KEEP);
  await wait(700);
  expect(api.sent.map((one) => one.value?.main)).toEqual(['Mine']);
  expect(api.state.answers[PHONE]?.main).toBe('Mine');
  await read();
  await wait(700);
  expect(asked(page)).toBe(false);
  expect(boxOf(page)).toBe('Mine');
  expect(api.sent).toHaveLength(1);
});

it.each([
  ['Keep my answer', KEEP],
  ['Use the other answer', TAKE],
])('after "%s" the focus is on the question’s box, not lost with the button', async (_, button) => {
  const { page } = await choosing();
  page.host.querySelector<HTMLElement>(button)?.focus();
  await page.click(button);
  await wait(700);
  expect(asked(page)).toBe(false);
  expect(document.activeElement).toBe(page.host.querySelector(BOX));
});

it('an answer kept after its first save landed unheard goes under a new id, or it would not land', async () => {
  const { api, page, drop, back } = await form();
  await page.click(OPEN);
  await page.type(BOX, 'Mine');
  api.next('lost');
  await wait(700);
  expect(api.state.answers[PHONE]?.main, 'setup: it landed').toBe('Mine');
  await drop();
  api.elsewhere({ [PHONE]: said('Theirs') });
  await back();
  expect(asked(page)).toBe(true);
  expect(api.ids('answer')).toHaveLength(1);
  await page.click(KEEP);
  await wait(700);
  expect(api.ids('answer')).toHaveLength(2);
  expect(new Set(api.ids('answer')).size).toBe(2);
  expect(api.state.answers[PHONE]?.main).toBe('Mine');
});

it('a kept answer that is lost on the way goes again under the id the choice gave it', async () => {
  const { api, page } = await choosing();
  api.next('lost');
  await page.click(KEEP);
  await wait(700);
  expect(page.find('[data-save="failed"]')).not.toBeNull();
  await page.click('[data-save="failed"] button');
  await wait(0);
  expect(api.ids('answer')).toHaveLength(2);
  expect(new Set(api.ids('answer')).size).toBe(1);
  expect(asked(page)).toBe(false);
});

it('using the other answer sends nothing and puts the draft away', async () => {
  const { api, page } = await choosing();
  await page.click(TAKE);
  await wait(700);
  expect(asked(page)).toBe(false);
  expect(boxOf(page)).toBe('Theirs');
  await page.unmount();
  const again = await form(sessionStorage, api);
  await again.page.click(OPEN);
  await wait(700);
  expect(boxOf(again.page)).toBe('Theirs');
  expect(asked(again.page)).toBe(false);
  expect(api.sent).toEqual([]);
});

it('a choice still open stays through a change of section, and other answers are saved', async () => {
  const { api, page } = await choosing();
  await page.type(`[data-question="${EMAIL}"] input`, 'hello@example.test');
  await page.click(ALL);
  await wait(0);
  expect(api.sent.map((one) => one.questionCode)).toEqual([EMAIL]);
  expect(page.find('[data-website-undecided]')?.textContent).toContain('1 answer was changed');
  await page.click(OPEN);
  await wait(0);
  expect(asked(page)).toBe(true);
  expect(boxOf(page)).toBe('Mine');
});

it('Submit waits for the choice and names the question, then goes in once', async () => {
  const { api, page } = await choosing();
  await page.click(ALL);
  await wait(0);
  await press(page);
  expect(api.sent).toEqual([]);
  expect(page.text()).toContain('Choose which answer to keep for “');
  expect(page.text()).toContain('in Your details');
  await page.click(OPEN);
  await wait(0);
  await page.click(TAKE);
  await page.click(ALL);
  await wait(0);
  expect(page.text()).not.toContain('Choose which answer to keep');
  await press(page);
  expect(api.state.submissions).toBe(1);
  expect(api.state.answers[PHONE]?.main).toBe('Theirs');
});

it('sign-out hands over the other waiting answers, never the one not chosen', async () => {
  const on = await choosing();
  await on.page.type(`[data-question="${EMAIL}"] input`, 'hello@example.test');
  await signOut(on);
  expect(on.api.sent.map((one) => one.questionCode)).toEqual([EMAIL]);
  expect(on.api.state.answers[PHONE]?.main).toBe('Theirs');
});

it('an answer still being typed asks too, and typing on does not send it', async () => {
  const { api, page, read } = await form();
  await page.click(OPEN);
  await page.type(BOX, 'Mi');
  api.elsewhere({ [PHONE]: said('Theirs') });
  await read();
  expect(asked(page)).toBe(true);
  await page.type(BOX, 'Mine');
  await wait(2_000);
  expect(asked(page)).toBe(true);
  expect(api.sent).toEqual([]);
  await page.click(KEEP);
  await wait(0);
  expect(api.state.answers[PHONE]?.main).toBe('Mine');
});

it('a third answer replaces the one shown, and is asked about again after a choice', async () => {
  const { api, page, read } = await choosing();
  api.elsewhere({ [PHONE]: said('Third') });
  await read();
  expect(other(page)).toBe('Third');
  api.next('lost');
  await page.click(KEEP);
  await wait(0);
  api.elsewhere({ [PHONE]: said('Fourth') });
  await read();
  expect(other(page)).toBe('Fourth');
  expect(api.sent).toHaveLength(1);
});

it('this page’s own earlier answer, saved unheard, is no question', async () => {
  const { api, page, drop, back } = await form();
  await page.click(OPEN);
  await page.type(BOX, 'Older');
  api.next('lost');
  await wait(700);
  await page.type(BOX, 'Newer');
  await drop();
  await back();
  expect(asked(page)).toBe(false);
  await wait(700);
  expect(api.state.answers[PHONE]?.main).toBe('Newer');
});

it('an answer typed on over one that lands after the colleague’s waits for the next read', async () => {
  const { api, page, read } = await form();
  const slow = held();
  await page.click(OPEN);
  await page.type(BOX, 'Older');
  api.next(slow.gate);
  await wait(700);
  await page.type(BOX, 'Newer');
  api.elsewhere({ [PHONE]: said('Theirs') });
  await read();
  await slow.land();
  await wait(700);
  expect(api.sent.map((one) => one.value?.main)).toEqual(['Older']);
  expect(asked(page), 'the page cannot say yet which came last').toBe(false);
  await read();
  await wait(0);
  expect(api.sent.map((one) => one.value?.main)).toEqual(['Older', 'Newer']);
});

it('a tab opened again with the answer still waiting asks before it is sent', async () => {
  const { api, page, drop } = await form();
  await page.click(OPEN);
  await page.type(BOX, 'Mine');
  await drop();
  await page.unmount();
  api.state.down = false;
  api.elsewhere({ [PHONE]: said('Theirs') });
  const again = await form(sessionStorage, api);
  await again.page.click(OPEN);
  await wait(700);
  expect(asked(again.page)).toBe(true);
  expect(boxOf(again.page)).toBe('Mine');
  expect(api.sent).toEqual([]);
});
