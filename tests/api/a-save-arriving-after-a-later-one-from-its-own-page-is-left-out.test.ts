// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: #716: a preference or availability save arriving after a later one of its own browser page is answered applied and left out, on one connection and on two that meet on the row; another page's save and an unnumbered one are kept as they arrive; a malformed order counts as none and refuses nothing; one person's page never leaves out another person's save; a row keeps 64 pages' marks.
//
// #716: a save whose answer was lost can reach the server after a later save
// from the same browser page was acknowledged. Each save carries its page and
// its number there; one the page has already followed is answered as applied and
// leaves the later choice. Another page's save, and one with no number, are
// kept in the order they arrive, and neither makes the server forget what a
// page has saved. Availability keeps the same rule.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { savePreference } from '../../packages/core-records/src/preferences/store.ts';
import { SAVE_MARKS_KEPT } from '../../packages/core-records/src/preferences/save-marks.ts';
import { SAVE_ORDER_HEADER, saveOrderText } from '../../packages/core-wire/src/index.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { tokenFor, type Answer } from './fixture.ts';
import { call, fixture, read, usePreferencesWorld } from './preferences-world.ts';

const served = describe.skipIf(databaseUrlFromEnvironment() === undefined);
if (databaseUrlFromEnvironment() !== undefined) usePreferencesWorld('oa716order');

interface Reader {
  readonly who: Member;
  readonly token: string;
}

/** A person of their own for each case, so no case reads another's marks. */
async function reader(): Promise<Reader> {
  const who = await enrol(fixture.db.app, fixture.business, `Order ${randomUUID().slice(0, 8)}`);
  await fixture.db.app.withBusiness(fixture.business, async (tx) => {
    await grantTo(tx, who, 'read');
  });
  return { who, token: await tokenFor(who.presented.subject) };
}

const ordered = (page: string, count: number) => ({
  headers: { [SAVE_ORDER_HEADER]: saveOrderText({ page, count }) },
});

const choose = async (
  { token }: Reader,
  value: string,
  options: { readonly headers?: Readonly<Record<string, string>> } = {},
  operationId: string = randomUUID(),
): Promise<Answer> =>
  await call('preference.save', { operationId, preference: 'appearance', value }, token, options);

const chosen = async ({ token }: Reader): Promise<unknown> => (await read(token))['appearance'];

served('a preference save arriving late', () => {
  it('is answered applied and leaves the later choice of its own page', async () => {
    const ada = await reader();
    const page = randomUUID();
    expect((await choose(ada, 'light', ordered(page, 2))).status).toBe(200);
    expect((await choose(ada, 'dark', ordered(page, 1))).status).toBe(200);
    expect(await chosen(ada)).toBe('light');
    expect((await choose(ada, 'system', ordered(page, 3))).status).toBe(200);
    expect(await chosen(ada)).toBe('system');
  });

  it('leaves the choice another page made after it, and that page saves as it arrives', async () => {
    const ada = await reader();
    const [page, other] = [randomUUID(), randomUUID()];
    await choose(ada, 'light', ordered(page, 5));
    await choose(ada, 'system', ordered(other, 1));
    expect(await chosen(ada)).toBe('system');
    expect((await choose(ada, 'dark', ordered(page, 4))).status).toBe(200);
    expect(await chosen(ada)).toBe('system');
  });

  it('is still left out after a save with no order, which is kept as it arrives', async () => {
    const ada = await reader();
    const page = randomUUID();
    await choose(ada, 'light', ordered(page, 2));
    await choose(ada, 'system');
    expect(await chosen(ada)).toBe('system');
    await choose(ada, 'dark', ordered(page, 1));
    expect(await chosen(ada)).toBe('system');
  });
});

served('the order a save carries', () => {
  it('is judged for its own key alone', async () => {
    const ada = await reader();
    const page = randomUUID();
    await choose(ada, 'light', ordered(page, 2));
    const width = { operationId: randomUUID(), preference: 'rail.width', value: 300 };
    expect((await call('preference.save', width, ada.token, ordered(page, 1))).status).toBe(200);
    expect((await read(ada.token))['rail.width']).toBe(300);
  });

  it('replays one operation whether or not its retry carries the order', async () => {
    const ada = await reader();
    const operationId = randomUUID();
    const first = await choose(ada, 'dark', ordered(randomUUID(), 1), operationId);
    expect(first.status).toBe(200);
    expect(await choose(ada, 'dark', {}, operationId)).toStrictEqual(first);
  });

  it.each([
    ['a number past the safe whole numbers', `${randomUUID()}.9007199254740992`],
    ['a number no column holds', `${randomUUID()}.100000000000000000000`],
    ['a number of nothing', `${randomUUID()}.0`],
    ['a page that is not a UUID', 'my-page.1'],
    ['two orders', `${randomUUID()}.1, ${randomUUID()}.2`],
  ])('counts as none when it is %s: the save is kept as it arrives', async (_case, order) => {
    const ada = await reader();
    const page = randomUUID();
    await choose(ada, 'light', ordered(page, 2));
    const kept = await choose(ada, 'dark', { headers: { [SAVE_ORDER_HEADER]: order } });
    expect(kept.status, JSON.stringify(kept.body)).toBe(200);
    expect(await chosen(ada)).toBe('dark');
    // Nor does it make the server forget what a page has saved.
    await choose(ada, 'system', ordered(page, 1));
    expect(await chosen(ada)).toBe('dark');
  });

  it('leaves out no save of another person, whose page has the same id', async () => {
    const [ada, ben] = [await reader(), await reader()];
    const page = randomUUID();
    await choose(ada, 'light', ordered(page, 9));
    expect((await choose(ben, 'dark', ordered(page, 1))).status).toBe(200);
    expect([await chosen(ada), await chosen(ben)]).toStrictEqual(['light', 'dark']);
  });
});

/** The value a page's first and second save choose. */
const valueOf = (count: number): string => (count === 2 ? 'light' : 'dark');

served('two saves of one page meeting on the row', () => {
  it.each([
    ['the earlier waiting for the later', 2, 1],
    ['the later waiting for the earlier', 1, 2],
  ])('keep the later choice, %s', async (_case, holding, waiting) => {
    const ada = await reader();
    const page = randomUUID();
    const held = await hold(fixture.db.appUrl, fixture.business, async (tx) => {
      const mark = { page, count: holding };
      await savePreference(tx, ada.who.personId, 'appearance', valueOf(holding), mark);
    });
    const late = choose(ada, valueOf(waiting), ordered(page, waiting));
    try {
      await waitingOn(fixture.db.admin, 'transactionid', 'public.person_preferences');
    } finally {
      await held.letGo();
    }
    expect((await late).status).toBe(200);
    expect(await chosen(ada)).toBe('light');
  });
});

/** The pages' marks on the one row `who` has in `table`. */
async function marksOf(
  { who }: Reader,
  table: 'person_preferences' | 'person_availability',
): Promise<Readonly<Record<string, unknown>>> {
  const rows = await fixture.db.admin.execute<{ marks: Record<string, unknown> }>(
    `select save_marks as marks from public.${table} where person_id = $1`,
    [who.personId],
  );
  expect(rows).toHaveLength(1);
  return rows[0]?.marks ?? {};
}

served('the marks a row keeps', () => {
  it('are those of the pages that saved it last, and no more', async () => {
    const ada = await reader();
    const pages = Array.from({ length: SAVE_MARKS_KEPT + 6 }, () => randomUUID());
    await fixture.db.app.withBusiness(fixture.business, async (tx) => {
      for (const page of pages) {
        // eslint-disable-next-line no-await-in-loop -- one save after another
        await savePreference(tx, ada.who.personId, 'appearance', 'dark', { page, count: 1 });
      }
    });
    const kept = Object.keys(await marksOf(ada, 'person_preferences'));
    expect(new Set(kept)).toStrictEqual(new Set(pages.slice(-SAVE_MARKS_KEPT)));
  });
});

const change = async ({ token }: Reader, body: object, order?: string): Promise<Answer> =>
  await call('account.availability', body as Record<string, unknown>, token, {
    headers: order === undefined ? {} : { [SAVE_ORDER_HEADER]: order },
  });

const stored = async ({ who }: Reader): Promise<unknown> =>
  (
    await fixture.db.admin.execute(
      'select state, reason from public.person_availability where person_id = $1',
      [who.personId],
    )
  )[0];

served('an availability change arriving late', () => {
  it('is answered as asked and leaves the later one of its own page', async () => {
    const ada = await reader();
    const page = randomUUID();
    const back = await change(ada, { state: 'available' }, `${page}.2`);
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    const late = await change(ada, { state: 'away', reason: 'Lunch' }, `${page}.1`);
    expect(late.status).toBe(200);
    expect(await stored(ada)).toEqual({ state: 'available', reason: null });
    expect((await change(ada, { state: 'away', reason: 'Home' })).status).toBe(200);
    expect(await stored(ada)).toEqual({ state: 'away', reason: 'Home' });
  });

  it('is kept as it arrives with an order that is not one', async () => {
    const ada = await reader();
    await change(ada, { state: 'available' }, `${randomUUID()}.2`);
    expect((await change(ada, { state: 'away', reason: 'Lunch' }, 'my-page.1')).status).toBe(200);
    expect(await stored(ada)).toEqual({ state: 'away', reason: 'Lunch' });
  });
});

/** The two ways a save brings no mark: no header, and one that is not an order. */
const UNMARKED: readonly (readonly [string, string | undefined])[] = [
  ['no order', undefined],
  ['an order that is not one', 'my-page.1'],
];

/** As many pages as a row keeps, each saving once by `save`; the oldest at its number 2. */
async function filled(save: (order: string) => Promise<Answer>): Promise<string> {
  const oldest = randomUUID();
  const others = Array.from({ length: SAVE_MARKS_KEPT - 1 }, () => `${randomUUID()}.1`);
  for (const order of [`${oldest}.2`, ...others]) {
    // eslint-disable-next-line no-await-in-loop -- one save after another
    expect((await save(order)).status).toBe(200);
  }
  return oldest;
}

served('a row holding every mark it may', () => {
  it.each(UNMARKED)('forgets no page for a preference save with %s', async (_case, order) => {
    const ada = await reader();
    const save = async (value: string, sent?: string): Promise<Answer> =>
      await choose(
        ada,
        value,
        sent === undefined ? {} : { headers: { [SAVE_ORDER_HEADER]: sent } },
      );
    const oldest = await filled(async (sent) => await save('light', sent));
    const before = await marksOf(ada, 'person_preferences');
    expect(Object.keys(before)).toHaveLength(SAVE_MARKS_KEPT);
    expect((await save('system', order)).status).toBe(200);
    expect.soft(await marksOf(ada, 'person_preferences')).toStrictEqual(before);
    expect((await save('dark', `${oldest}.1`)).status).toBe(200);
    expect(await chosen(ada)).toBe('system');
  });

  it.each(UNMARKED)('forgets no page for an availability change with %s', async (_case, order) => {
    const ada = await reader();
    const oldest = await filled(async (sent) => await change(ada, { state: 'available' }, sent));
    const before = await marksOf(ada, 'person_availability');
    expect(Object.keys(before)).toHaveLength(SAVE_MARKS_KEPT);
    expect((await change(ada, { state: 'away', reason: 'Home' }, order)).status).toBe(200);
    expect.soft(await marksOf(ada, 'person_availability')).toStrictEqual(before);
    const late = await change(ada, { state: 'away', reason: 'Lunch' }, `${oldest}.1`);
    expect(late.status).toBe(200);
    expect(await stored(ada)).toEqual({ state: 'away', reason: 'Home' });
  });
});
