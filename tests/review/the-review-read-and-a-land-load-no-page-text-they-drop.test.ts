// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: The review read loads page text once, with the captures it answers, and a land loads none, while the carried pins and whether a carry is due stay as they were at every step.
/* eslint-disable max-lines-per-function -- one review followed from its first land to its carry */
//
// A landed page is stored with its whole text and HTML. Finding a pin again needs them, so a
// carry loads them; whether a carry is due, and which pins are carried, does not. The review
// read therefore loads page text once, with the captures it answers, and a land loads none.
// What each answers is pinned beside it at every step: before the next revision lands, after
// one width, after both, and once the pins are carried.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import type { Database } from '../../packages/core-records/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { c35World, spot, type C35World, type Lease } from './c35-world.ts';
import { claimUnder, pictureBytes, underLease } from './c35-landing.ts';
import {
  carryUnder,
  landedReview,
  must,
  nextRevision,
  observed,
  pinOn,
  quote,
  type Page,
} from './c35-x-carry.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) console.warn('Page text a review loads: DATABASE_URL is unset.');

let w: C35World;

beforeAll(async () => {
  if (serverUrl !== undefined) w = await c35World('pagetext');
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await w.world.drop();
});

/** In every page's text and in nothing else, so a row that holds it holds a page. */
const PAGE_TEXT = 'Open from eight until six';
const FIRST: Page = { text: `${PAGE_TEXT}. Book a visit today. Our team.`, document: 'a' };
const SECOND: Page = { text: `${PAGE_TEXT}. Book a visit today. Our people.`, document: 'c' };

/** The world's database, counting the statements that answer with page text. */
function countingPages(): { readonly database: Database; readonly loads: () => number } {
  let loads = 0;
  const database: Database = {
    log: w.world.db.app.log,
    close: async () => {},
    withBusiness: async (business, run) =>
      await w.world.db.app.withBusiness(
        business,
        async (tx) =>
          await run({
            ...tx,
            query: async (sql, params) => {
              const rows = await tx.query(sql, params);
              if (JSON.stringify(rows).includes(PAGE_TEXT)) loads += 1;
              return rows as never;
            },
          }),
      ),
  };
  return { database, loads: () => loads };
}

/** What the review read answers of its carry, and how many statements loaded page text for it. */
async function readCarry(reviewId: string) {
  const { database, loads } = countingPages();
  const answer = await executeRead(database, w.world.business, w.ava.presented, {
    read: 'review.read',
    reviewId,
  } as never);
  if (!('review' in answer)) throw new Error(`review.read refused: ${JSON.stringify(answer)}`);
  const { carried, carryDue, revisions } = answer.review;
  return {
    carried: carried.map((pin) => [pin.commentId, pin.fromRevisionId, pin.lost, pin.anchor]),
    carryDue,
    landed: revisions.map(({ captures }) => captures.filter((one) => one.observation).length),
    loads: loads(),
  };
}

/** Land one width of `revisionId`: its `carryDue`, and how many statements loaded page text. */
async function land(lease: Lease, revisionId: string, width: number, page: Page) {
  const { database, loads } = countingPages();
  const { result } = await underLease(
    w,
    lease,
    {
      command: 'review.capture_land',
      revisionId,
      width,
      picture: pictureBytes(width).toString('base64'),
      observation: observed(width, page),
    },
    database,
  );
  return { carryDue: must(result, 'review.capture_land')['carryDue'], loads: loads() };
}

describe.skipIf(serverUrl === undefined)('the page text a review loads', () => {
  it('is loaded once by the read that answers it, and by no land, whatever is due to be carried', async () => {
    const { reviewed, lease } = await landedReview(w, 'page text loaded once', FIRST);
    const { reviewId, revisionId: first } = reviewed;
    const found = await pinOn(w, first, { selector: [spot(), quote('Book a visit today')] });
    const lost = await pinOn(w, first, { selector: [spot(), quote('Our team')] });
    const none = { carried: [], carryDue: false, loads: 1 };
    expect(await readCarry(reviewId)).toStrictEqual({ ...none, landed: [2] });

    const second = await nextRevision(w, reviewed);
    must(await claimUnder(w, lease, second), 'review.capture_claim');
    expect(await readCarry(reviewId)).toStrictEqual({ ...none, landed: [2, 0] });

    expect(await land(lease, second, 1480, SECOND)).toStrictEqual({ carryDue: false, loads: 0 });
    expect(await readCarry(reviewId)).toStrictEqual({ ...none, landed: [2, 1] });

    expect(await land(lease, second, 390, SECOND)).toStrictEqual({ carryDue: true, loads: 0 });
    expect(await readCarry(reviewId)).toStrictEqual({ ...none, carryDue: true, landed: [2, 2] });

    // The carry does need the pages: it finds one pin again by its quote and loses the other.
    const carry = countingPages();
    const done = await carryUnder(w, lease, second, carry.database);
    expect(must(done.result, 'review.carry_pins')).toStrictEqual({
      revisionId: second,
      moved: 1,
      lost: 1,
    });
    expect(carry.loads()).toBe(1);
    const again = { source: second, width: 1480, selector: [quote('Book a visit today')] };
    expect(await readCarry(reviewId)).toStrictEqual({
      carried: [
        [lost, first, true, null],
        [found, first, false, again],
      ],
      carryDue: false,
      landed: [2, 2],
      loads: 1,
    });
  }, 120_000);
});
