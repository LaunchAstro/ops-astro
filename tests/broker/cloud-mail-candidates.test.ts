// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Bounded cloud-mail discovery must not let ineligible items or spent daily windows starve eligible recipients.
import { expect, it as vitestIt } from 'vitest';
import { emailDailyBatch } from '../../packages/core-custody/src/email-timing.ts';
import { whomToTry } from '../../packages/core-custody/src/mail-candidates.ts';
import { raiseInboxItem, recordDeliveryAttempt } from '../../packages/core-records/src/index.ts';
import { attemptsOf, itemFor, noDatabase, useEmailWorld, w } from './email-world.ts';
import {
  choices,
  commentBy,
  extra,
  freshInbox,
  timing,
  useTimingWorld,
} from './email-timing-world.ts';

const it = noDatabase ? vitestIt.skip : vitestIt;
useEmailWorld();
useTimingWorld();

const dailyPeople = async (limit: number | null) =>
  await w.db.app.withBusiness(w.alpha, async (tx) => await whomToTry(tx, timing(), 'daily', limit));

it('a bounded daily batch reaches an eligible item beyond seen, sent and instant items', async () => {
  await freshInbox();
  const ids = [];
  for (let n = 0; n < 4; n += 1) {
    // oxlint-disable-next-line no-await-in-loop -- produce independent valid inbox facts
    ids.push(await itemFor(w.task, 'mention'));
  }
  const [seen, sent, instant, eligible] = ids.toSorted();
  if (!seen || !sent || !instant || !eligible) throw new Error('Missing fixture items.');
  await w.db.admin.execute(
    'insert into public.inbox_attention (business_id, item_id, person_id) values ($1, $2, $3)',
    [w.alpha, seen, w.person],
  );
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await recordDeliveryAttempt(tx, { itemId: sent, channel: 'email', state: 'accepted' });
  });
  await w.db.admin.execute('update public.inbox_items set reason = $1 where id = $2', [
    'assignment',
    instant,
  ]);
  choices.set(`${w.person}/assignment`, 'instant');
  const settings = timing();
  expect(
    await emailDailyBatch(w.db.app, w.alpha, w.person, {
      ...settings,
      mail: { ...settings.mail, maxBatchItems: 1 },
    }),
  ).toMatchObject({ ok: true, items: 1 });
  expect((await attemptsOf(eligible)).map((row) => row.state)).toEqual(['asked', 'accepted']);
  expect(await attemptsOf(seen)).toEqual([]);
  expect(await attemptsOf(instant)).toEqual([]);
});

it('a bounded daily discovery counts distinct recipients before its limit', async () => {
  await freshInbox();
  await itemFor(w.task, 'mention');
  await itemFor(w.task, 'assignment');
  await itemFor(w.task, 'waiting_run');
  await itemFor(w.task, 'mention', { id: w.alpha, person: extra.clientA2 });
  expect(await dailyPeople(2)).toEqual([w.person, extra.clientA2]);
});

it('a spent daily window cannot occupy the bounded slot ahead of another recipient', async () => {
  await freshInbox();
  await itemFor(w.task, 'mention');
  expect(await emailDailyBatch(w.db.app, w.alpha, w.person, timing())).toMatchObject({ ok: true });
  await itemFor(w.task, 'assignment');
  await itemFor(w.task, 'mention', { id: w.alpha, person: extra.clientA2 });
  expect(await dailyPeople(1)).toEqual([extra.clientA2]);
  // Existing unbounded discovery still delegates the window check to the sending broker.
  expect(await dailyPeople(null)).toEqual([w.person, extra.clientA2]);
});

it('a proven-unsent attempt releases the daily window before bounded discovery', async () => {
  await freshInbox();
  const item = await itemFor(w.task, 'mention');
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await recordDeliveryAttempt(tx, {
      itemId: item,
      channel: 'email',
      state: 'asked',
      evidence: 'batch:daily',
    });
    await recordDeliveryAttempt(tx, {
      itemId: item,
      channel: 'email',
      state: 'failed',
      evidence: 'expired',
    });
  });
  expect(await dailyPeople(1)).toEqual([w.person]);
});

it('bounded daily discovery leaves inaccessible tasks behind without occupying its slot', async () => {
  await freshInbox();
  await itemFor(w.otherTask, 'mention');
  await itemFor(w.task, 'mention', { id: w.alpha, person: extra.clientA2 });
  expect(await dailyPeople(1)).toEqual([extra.clientA2]);
});

it('bounded instant discovery pages past ordinary items and honours a chosen instant category', async () => {
  await freshInbox();
  choices.set(`${w.person}/mention`, 'off');
  choices.set(`${w.person}/assignment`, 'instant');
  for (let n = 0; n < 101; n += 1) {
    // oxlint-disable-next-line no-await-in-loop -- exceed one discovery page with valid distinct facts
    await itemFor(w.task, 'mention');
  }
  const eligible = await itemFor(w.task, 'assignment');
  const picked = await w.db.app.withBusiness(
    w.alpha,
    async (tx) => await whomToTry(tx, timing(), 'at_once', 1),
  );
  expect(picked).toEqual([eligible]);
});

it('bounded daily discovery skips a person whose only waiting category is switched off', async () => {
  await freshInbox();
  choices.set(`${w.person}/mention`, 'off');
  await itemFor(w.task, 'mention');
  await itemFor(w.task, 'mention', { id: w.alpha, person: extra.clientA2 });
  expect(await dailyPeople(1)).toEqual([extra.clientA2]);
});

async function relationshipItem(task: string, to: string): Promise<string> {
  const comment = await commentBy(task, 'agent');
  return await w.db.app.withBusiness(
    w.alpha,
    async (tx) =>
      await raiseInboxItem(tx, {
        recipientPersonId: to,
        subjectRecordId: task,
        reason: 'client_comment',
        fact: { kind: 'record', id: comment },
      }),
  );
}

async function spendClientWeek(): Promise<void> {
  const item = await relationshipItem(w.task, w.person);
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await recordDeliveryAttempt(tx, {
      itemId: item,
      channel: 'email',
      state: 'asked',
      evidence: 'class:relationship',
      observedAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
    });
  });
}

it('a capped client cannot occupy the bounded daily or instant slot ahead of another client', async () => {
  await freshInbox();
  await spendClientWeek();
  await relationshipItem(w.task, w.person);
  const available = await relationshipItem(w.otherTask, extra.clientB);
  expect(await dailyPeople(1)).toEqual([extra.clientB]);
  choices.set(`${w.person}/client_comment`, 'instant');
  choices.set(`${extra.clientB}/client_comment`, 'instant');
  const picked = await w.db.app.withBusiness(
    w.alpha,
    async (tx) => await whomToTry(tx, timing(), 'at_once', 1),
  );
  expect(picked).toEqual([available]);
});

it('a bounded batch reaches an uncapped item after earlier capped relationship items', async () => {
  await freshInbox();
  await spendClientWeek();
  const ids = [];
  for (let n = 0; n < 6; n += 1) {
    // oxlint-disable-next-line no-await-in-loop -- valid relationship items under the spent cap
    ids.push(await relationshipItem(w.task, w.person));
  }
  const eligible = ids.toSorted().at(-1);
  if (!eligible) throw new Error('Missing fixture item.');
  await w.db.admin.execute('update public.inbox_items set reason = $1 where id = $2', [
    'mention',
    eligible,
  ]);
  const settings = timing();
  expect(
    await emailDailyBatch(w.db.app, w.alpha, w.person, {
      ...settings,
      mail: { ...settings.mail, maxBatchItems: 1 },
    }),
  ).toMatchObject({ ok: true, items: 1 });
  expect((await attemptsOf(eligible)).map((row) => row.state)).toEqual(['asked', 'accepted']);
  for (const id of ids.filter((candidate) => candidate !== eligible)) {
    // oxlint-disable-next-line no-await-in-loop
    expect(await attemptsOf(id)).toEqual([]);
  }
});
