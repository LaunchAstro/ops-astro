// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: C35-X: a pickup that finds no width left to land on a first revision, or on a revision whose pins its own pass already carried, makes no review.carry_pins call, writes no carry and ends NO_CAPTURE_ASKED.
//
// C35-X: a picked-up capture step that finds no width left to land calls `review.carry_pins`
// only when the task's newest revision still has a carry due. A first revision has no pin
// before it, and a second revision whose pin the land's own pass already carried has nothing
// left to carry: each later pickup ends `NO_CAPTURE_ASKED`, failed, with no carry call and no
// carry written.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { chromiumAt } from '../../apps/site-runner/picture-browser.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { c35World, underReview, type C35World } from '../review/c35-world.ts';
import { carriesOnto, carryCount, nextRevision, pinOn } from '../review/c35-x-carry.ts';
import { agentCalls, capturePass, queueCapture, replay } from './c35-runner-world.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) console.warn('C35-X runner no carry due: DATABASE_URL is unset.');

let w: C35World;

beforeAll(async () => {
  if (serverUrl !== undefined) w = await c35World('c35xrunnodue');
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await w.world.drop();
});
afterEach(() => vi.restoreAllMocks());

describe.skipIf(serverUrl === undefined)('C35-X the site runner retries only a due carry', () => {
  it('C35-X a pickup with no carry due makes no carry call', async () => {
    const reviewed = await underReview(w, 'the runner finds nothing left to do');
    const transport = replay();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await queueCapture(w, reviewed);
    await capturePass(w, { call: agentCalls(w), transport, browserAt: chromiumAt });

    // A first revision, landed: nothing before it to carry.
    await queueCapture(w, reviewed);
    const afterFirst = agentCalls(w);
    const firstAgain = await capturePass(w, { call: afterFirst, transport, browserAt: chromiumAt });

    // A second revision with a pin before it, landed and carried in the same pass.
    const pin = await pinOn(w, reviewed.revisionId);
    const second = await nextRevision(w, reviewed);
    await queueCapture(w, reviewed);
    const carrying = agentCalls(w);
    await capturePass(w, { call: carrying, transport, browserAt: chromiumAt });
    expect(carrying.sent.filter((one) => one.verb === 'review.carry_pins')).toHaveLength(1);
    await queueCapture(w, reviewed);
    const afterCarry = agentCalls(w);
    const secondAgain = await capturePass(w, {
      call: afterCarry,
      transport,
      browserAt: chromiumAt,
    });

    const nothing = [{ taskId: reviewed.taskId, outcome: 'NO_CAPTURE_ASKED' }];
    expect([firstAgain, secondAgain]).toStrictEqual([nothing, nothing]);
    for (const pass of [afterFirst, afterCarry]) {
      const verbs = pass.sent.map((one) => one.verb);
      expect(verbs.slice(verbs.indexOf('task.pickup') + 1)).toStrictEqual(['task.handback']);
      expect(pass.sent.find((one) => one.verb === 'task.handback')?.body).toMatchObject({
        outcome: 'failed',
        report: { capture: 'NO_CAPTURE_ASKED' },
      });
    }
    expect((await carriesOnto(w, second)).map((row) => row.comment_id)).toStrictEqual([pin]);
    expect(await carryCount(w, w.world.business)).toBe(1);
  }, 240_000);
});
