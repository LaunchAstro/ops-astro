// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: C35-X: a carry refused after every width landed is retried on the task's next pickup: once the API's recovery pass (sweepLostWorkers) reserves the step again, the runner finds no width to land, sees the newest revision's carry still due, and calls review.carry_pins once under the new lease; the pin is carried once and client B's due carry and the beta business are untouched.
//
// C35-X: the runner's lease runs out between the land that answered `carryDue` and its carry, so
// the API refuses the carry and the pass fails with every width landed. The API's recovery pass
// fences the lapsed lease, records the drop and reserves the step again. On the task's next
// pickup no width is left to land, yet the newest revision still has a carry due: the runner
// calls `review.carry_pins` for that revision once, under the new lease, the pin is carried
// once, and the step is handed back completed. Nothing crosses: client B's review in the same
// business, its own carry still due, and the beta business carry nothing.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentCall } from '../../apps/site-runner/claims.ts';
import { chromiumAt } from '../../apps/site-runner/picture-browser.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import type { Transport } from '../../packages/core-connectors/src/index.ts';
import type { BusinessId } from '../../packages/core-records/src/index.ts';
import { sweepLostWorkers } from '../../packages/core-runtime/src/index.ts';
import {
  B_FILE,
  B_PAGE,
  c35World,
  underReview,
  type C35World,
  type Reviewed,
} from '../review/c35-world.ts';
import { underLease } from '../review/c35-landing.ts';
import {
  carriesOnto,
  carryCount,
  landedReview,
  landPage,
  must,
  nextRevision,
  pinOn,
} from '../review/c35-x-carry.ts';
import { agentCalls, capturePass, leaseOn, queueCapture, replay } from './c35-runner-world.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) console.warn('C35-X runner carry retry: DATABASE_URL is unset.');

let w: C35World;

beforeAll(async () => {
  if (serverUrl !== undefined) w = await c35World('c35xrunretry');
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await w.world.drop();
});
afterEach(() => vi.restoreAllMocks());

/**
 * Client B's review with a pin, its next revision landed at both widths and never carried, so a
 * carry onto it is due, its lease handed back; and the beta business's carry count.
 */
async function owedElsewhere(): Promise<{ readonly secondB: string; readonly beta: number }> {
  const atB = { partyId: w.partyB, pageUrl: B_PAGE, path: B_FILE };
  const page = { text: 'Book a visit today.', document: 'b' };
  const b = await landedReview(w, 'client B review', page, atB);
  await pinOn(w, b.reviewed.revisionId);
  const secondB = await nextRevision(w, b.reviewed, atB);
  await landPage(w, b.lease, secondB, { text: 'Book a visit this week.', document: 'c' });
  const back = { command: 'task.handback', outcome: 'completed', report: {} };
  must((await underLease(w, b.lease, back)).result, 'task.handback');
  return { secondB, beta: await carryCount(w, w.beta) };
}

/** The detail of the pass's `task.pickup` answer. */
function pickedUp(sent: ReturnType<typeof agentCalls>['sent']): Record<string, unknown> {
  const answer = sent.find((one) => one.verb === 'task.pickup')?.answer;
  expect(answer).toHaveProperty('detail');
  return (answer as { detail: Record<string, unknown> }).detail;
}

interface Refused {
  readonly reviewed: Reviewed;
  readonly pin: string;
  readonly second: string;
  readonly refused: Record<string, unknown>;
}

/**
 * A review's second revision, with a pin before it, landed at both widths by the runner, whose
 * lease runs out on the database's clock just before its carry: the API refuses the carry, the
 * pass fails and nothing is carried.
 */
async function refusedAfterTheLands(transport: Transport): Promise<Refused> {
  const reviewed = await underReview(w, 'the runner carries on its next pickup');
  await queueCapture(w, reviewed);
  await capturePass(w, { call: agentCalls(w), transport, browserAt: chromiumAt });
  const pin = await pinOn(w, reviewed.revisionId);
  const second = await nextRevision(w, reviewed);
  await queueCapture(w, reviewed);
  const sent = agentCalls(w);
  const expiring: AgentCall = async (verb, body, pickup) => {
    if (verb === 'review.carry_pins') {
      await w.world.db.admin.execute(
        'update public.leases set expires_at = clock_timestamp() where id = $1',
        [body['leaseId']],
      );
    }
    return await sent(verb, body, pickup);
  };
  await expect(
    capturePass(w, { call: expiring, transport, browserAt: chromiumAt }),
  ).rejects.toMatchObject({ name: 'PinsUncarried', code: 'LEASE_EXPIRED' });
  expect(sent.sent.filter((one) => one.verb === 'review.capture_land')).toHaveLength(2);
  expect(await carriesOnto(w, second)).toStrictEqual([]);
  return { reviewed, pin, second, refused: pickedUp(sent.sent) };
}

describe.skipIf(serverUrl === undefined)('C35-X the site runner retries a refused carry', () => {
  it('C35-X a carry refused after the lands is carried on the next pickup', async () => {
    const { secondB, beta } = await owedElsewhere();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const transport = replay();
    const { reviewed, pin, second, refused } = await refusedAfterTheLands(transport);
    // The API's recovery pass sweeps the lost worker's lease and reserves the step again.
    await w.world.db.app.withBusiness(
      w.world.business as BusinessId,
      async (tx) => await sweepLostWorkers(tx),
    );

    const call = agentCalls(w);
    const captured = await capturePass(w, { call, transport, browserAt: chromiumAt });

    expect(captured).toStrictEqual([{ taskId: reviewed.taskId, outcome: 'carried' }]);
    // Nothing left to claim or land: the pickup goes straight to one carry, then the hand-back.
    const verbs = call.sent.map((one) => one.verb);
    expect(verbs.slice(verbs.indexOf('task.pickup') + 1)).toStrictEqual([
      'review.carry_pins',
      'task.handback',
    ]);
    const picked = pickedUp(call.sent);
    const lease = await leaseOn(w, reviewed.taskId);
    expect(lease?.id).toBe(picked['leaseId']);
    expect(lease?.id).not.toBe(refused['leaseId']);
    expect(Number(picked['fence'])).toBeGreaterThan(Number(refused['fence']));
    expect(lease?.holder).toBe(w.world.agentActorId);
    const carry = call.sent.find((one) => one.verb === 'review.carry_pins');
    expect(carry?.body).toStrictEqual({
      leaseId: picked['leaseId'],
      fence: picked['fence'],
      revisionId: second,
    });
    expect(carry?.pickup).toBe(picked['credential']);
    expect(carry?.answer).toMatchObject({ detail: { revisionId: second } });
    const handback = call.sent.find((one) => one.verb === 'task.handback');
    expect(handback?.body).toMatchObject({ outcome: 'completed', report: { capture: 'carried' } });

    // The pin is carried once, onto the newest revision only.
    const carries = await carriesOnto(w, second);
    expect(carries.map((row) => [row.comment_id, row.from_revision_id])).toStrictEqual([
      [pin, reviewed.revisionId],
    ]);

    // Client B's due carry and the beta business are untouched.
    expect(await carriesOnto(w, secondB)).toStrictEqual([]);
    expect(await carryCount(w, w.beta)).toBe(beta);
  }, 240_000);
});
