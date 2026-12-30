// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// The website form while its background read fails and comes back (#3356), against a stand-in of
// the operation register (`website-form-support.tsx`). A submit goes in once however often the
// same answers are pressed until the page shows it. Saves of one question land in the order they
// were typed, and typed words stay.

import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { takePendingWrites } from '../../apps/web/src/session/pending-writes.ts';
import { BOX, OPEN, PHONE, boxOf, form, held, press, said, wait } from './website-form-support.tsx';

const lostAfter = async (gate: Promise<void>): Promise<void> => {
  await gate;
  throw new TypeError('offline');
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});
afterEach(() => {
  vi.useRealTimers();
  sessionStorage.clear();
});

it('a submit whose answer was lost goes in once when pressed again after a failed read', async () => {
  const { api, page, drop, back } = await form();
  api.next('lost');
  await press(page);
  await drop();
  await back();
  await press(page);
  expect(api.ids('submit')).toHaveLength(2);
  expect(new Set(api.ids('submit')).size).toBe(1);
  expect(api.state.submissions).toBe(1);
});

it('a submit still on its way when the form returns goes in once, and the page then says so', async () => {
  const { api, page, drop, back } = await form();
  const slow = held();
  api.next(slow.gate);
  await page.click('[data-website-submit] button');
  await drop();
  await back();
  await press(page);
  await slow.land();
  expect(api.state.submissions).toBe(1);
  expect(page.text()).toContain('Submitted on');
});

it('a submit that landed is the same one until the page shows it, and a new one after', async () => {
  const { api, page } = await form();
  const reading = held();
  api.state.reading = reading.gate;
  await press(page);
  expect(page.text(), 'setup: the page does not show it yet').not.toContain('Submitted on');
  await press(page);
  expect(api.state.submissions).toBe(1);
  await reading.land();
  expect(page.text()).toContain('Submitted on');
  await press(page);
  expect(api.state.submissions).toBe(2);
});

it('a submit pressed again after "too busy" keeps the id of the lost one', async () => {
  const { api, page } = await form();
  api.next('lost', 'busy');
  await press(page);
  await press(page);
  await press(page);
  expect(api.ids('submit')).toHaveLength(3);
  expect(api.state.submissions).toBe(1);
});

it('answers changed back after two lost submits go in as a new submission', async () => {
  const { api, page, read } = await form();
  const first = api.state.answers[PHONE]!;
  api.next('lost', 'lost');
  await press(page);
  api.elsewhere({ [PHONE]: said('Changed') });
  await read();
  await press(page);
  api.elsewhere({ [PHONE]: first });
  await read();
  await press(page);
  expect(api.ids('submit')).toHaveLength(3);
  expect(api.state.submissions).toBe(3);
});

it('a submit refused as "too busy" leaves the lost one before it its id', async () => {
  const { api, page, read } = await form();
  const first = api.state.answers[PHONE]!;
  api.next('lost', 'busy');
  await press(page);
  api.elsewhere({ [PHONE]: said('Changed') });
  await read();
  await press(page);
  api.elsewhere({ [PHONE]: first });
  await read();
  await press(page);
  expect(api.ids('submit')).toHaveLength(3);
  expect(api.state.submissions).toBe(1);
});

it('an answer typed after a slow one lands after it, though the form went and came back', async () => {
  const { api, page, drop, back } = await form();
  const slow = held();
  await page.click(OPEN);
  await page.type(BOX, 'Older');
  api.next(slow.gate);
  await wait(700);
  await page.type(BOX, 'Newer');
  await drop();
  await back();
  await wait(700);
  await slow.land();
  await wait(700);
  expect(api.sent.map((one) => one.value?.main)).toEqual(['Older', 'Newer']);
  expect(api.state.answers[PHONE]?.main).toBe('Newer');
  expect(boxOf(page)).toBe('Newer');
});

it('an answer whose save was lost as the read failed goes again under its first id', async () => {
  const { api, page, drop, back } = await form();
  const slow = held();
  await page.click(OPEN);
  await page.type(BOX, 'Typed');
  api.next(lostAfter(slow.gate));
  await wait(700);
  await drop();
  await slow.land();
  await back();
  expect(api.ids('answer')).toHaveLength(2);
  expect(new Set(api.ids('answer')).size).toBe(1);
  expect(api.state.answers[PHONE]?.main).toBe('Typed');
});

it('an answer waits through a failed read with the browser’s storage off', async () => {
  const { api, page, drop, back } = await form(null);
  await page.click(OPEN);
  await page.type(BOX, 'Typed');
  await drop();
  await wait(2_000);
  expect(api.sent).toEqual([]);
  await back();
  expect(boxOf(page)).toBe('Typed');
  expect(api.state.answers[PHONE]?.main).toBe('Typed');
});

it('an answer is handed over at sign-out while the form is off the page', async () => {
  const { api, page, drop } = await form();
  await page.click(OPEN);
  await page.type(BOX, 'Typed');
  await drop();
  const writes = takePendingWrites(api.client);
  await act(async () => {
    await Promise.all(writes.map(async (write) => await write(new AbortController().signal)));
  });
  expect(api.state.answers[PHONE]?.main).toBe('Typed');
});

it('an answer changed by a colleague while the form was off the page shows as theirs', async () => {
  const { api, page, drop, back } = await form();
  await page.click(OPEN);
  await page.type(BOX, 'Mine');
  await wait(700);
  await drop();
  api.elsewhere({ [PHONE]: said('Theirs') });
  await back();
  expect(boxOf(page)).toBe('Theirs');
  expect(api.sent).toHaveLength(1);
});

it('an answer that came due while the client was archived is saved once it is restored', async () => {
  const { api, page, read } = await form();
  await page.click(OPEN);
  await page.type(BOX, 'Typed');
  api.state.archived = true;
  await read();
  await wait(700);
  expect(api.sent).toEqual([]);
  api.state.archived = false;
  await read();
  expect(api.state.answers[PHONE]?.main).toBe('Typed');
});
