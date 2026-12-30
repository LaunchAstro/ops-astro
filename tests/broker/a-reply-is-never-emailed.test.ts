// SPDX-License-Identifier: AGPL-3.0-only
//
// #4056: a reply in a thread is told in Notifications and never by email,
// whatever the person chose, by any way an item reaches the mail. A mention
// beside it, chosen alike, is picked, so each selection is seen to work.

import { expect, it as vitestIt } from 'vitest';
import {
  emailAtOnce,
  emailDailyBatch,
  sendInboxEmail,
} from '../../packages/core-custody/src/index.ts';
import { whomToTry } from '../../packages/core-custody/src/mail-candidates.ts';
import { attemptsOf, itemFor, MAIL, noDatabase, useEmailWorld, w } from './email-world.ts';
import { choices, extra, freshInbox, timing, useTimingWorld } from './email-timing-world.ts';

const it = noDatabase ? vitestIt.skip : vitestIt;
useEmailWorld();
useTimingWorld();

const targets = async (kind: 'at_once' | 'daily', limit: number | null) =>
  await w.db.app.withBusiness(w.alpha, async (tx) => await whomToTry(tx, timing(), kind, limit));

it('no selection picks a reply, chosen at once or for the day', async () => {
  await freshInbox();
  const reply = await itemFor(w.task, 'reply');
  for (const limit of [5, null]) {
    choices.set(`${w.person}/reply`, 'daily_batch');
    // oxlint-disable-next-line no-await-in-loop -- one world, one choice at a time
    expect(await targets('daily', limit)).toEqual([]);
    choices.set(`${w.person}/reply`, 'instant');
    // oxlint-disable-next-line no-await-in-loop -- the same
    expect(await targets('at_once', limit)).toEqual([]);
  }
  await itemFor(w.task, 'mention', { id: w.alpha, person: extra.clientA2 });
  expect(await targets('daily', 5)).toEqual([extra.clientA2]);
  expect(await attemptsOf(reply)).toEqual([]);
});

it('no send takes one: alone, at once, or in the day’s email beside a mention', async () => {
  await freshInbox();
  const reply = await itemFor(w.task, 'reply');
  choices.set(`${w.person}/reply`, 'instant');
  expect(await sendInboxEmail(w.db.app, w.alpha, reply, w.broker, MAIL)).toEqual({
    ok: false,
    code: 'NOT_EMAILED',
  });
  expect(await emailAtOnce(w.db.app, w.alpha, reply, timing())).toEqual({
    ok: false,
    code: 'NOT_AT_ONCE',
  });
  choices.set(`${w.person}/reply`, 'daily_batch');
  expect(await emailDailyBatch(w.db.app, w.alpha, w.person, timing())).toMatchObject({ ok: false });
  const mention = await itemFor(w.task, 'mention');
  expect(await emailDailyBatch(w.db.app, w.alpha, w.person, timing())).toMatchObject({
    ok: true,
    items: 1,
  });
  expect((await attemptsOf(mention)).map((row) => row.state)).toEqual(['asked', 'accepted']);
  expect(await attemptsOf(reply)).toEqual([]);
});
