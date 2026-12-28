// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: the sign-in code step racing an ending (#2815): a member's access ended, a member's membership ended alone, a member's acting identity deactivated alone, or a client's one share revoked, committed at each stop of the code step (the first lookup's entry and its return among them) against a good or malformed provider answer, leaves only the one standing refusal unless it committed after the record transaction, whose token the door then refuses
//
// The sign-in code step racing an ending committed on another connection, at
// each of its stops (sign-in-code-step-race-points.ts): a member's access
// ended, a member's membership ended alone, a member's acting identity
// deactivated alone, and a client's one read share revoked, each against a
// good code and a verify answer that is not a session.
//
// The question each case asks: when the ending committed before the record
// transaction committed, does anything but the one wrong-password answer
// leave? An ending committed after it is ordered after the act, so the
// upgraded token (or the act's own provider refusal) may leave; then the door
// must refuse that token's very next call.

import { describe, expect, it } from 'vitest';
import { providerRefusal } from '../../packages/core-commands/src/commands/account-factor-provider.ts';
import { statusOf } from '../../packages/core-records/src/register.ts';
import { advisoryLock } from '../../packages/core-records/src/tenancy/database.ts';
import { serverUrl } from '../acceptance/world.ts';
import {
  ANCHORS,
  behindTheEndingsChain,
  behindTheFactorLock,
  plainly,
  SEQUENCE,
  STOPS,
  type End,
  type Schedule,
  type Stop,
} from './sign-in-code-step-race-points.ts';
import { racedCodeStep, type CodeRace } from './sign-in-code-step-race-order.ts';
import { ENDINGS, member, type Target } from './sign-in-code-step-race-targets.ts';
import { logouts, refusalText, useRacePools } from './sign-in-race-pools.ts';
import {
  answerWith,
  doorAdmits,
  ended,
  json,
  OWN_PAGES,
  post,
  tokenFor,
  UPGRADING,
  useSignInWorld,
  world,
  type Posted,
  type Reply,
} from './sign-in-world.ts';

useSignInWorld('signincoderace');
useRacePools();

const ANSWERS: readonly (readonly ['good' | 'malformed', Reply])[] = [
  ['good', UPGRADING],
  ['malformed', json(200, { nothing: true })],
];

type Plan = 'held' | 'factor lock' | 'chain';
/** Each stop and how it is held; the factor lock is reached on a good answer only. */
const PLANS: readonly (readonly [Stop, Plan])[] = [
  ['S1', 'held'],
  ['L1', 'held'],
  ['S2', 'held'],
  ['S3', 'held'],
  ['S4', 'held'],
  ['S5', 'held'],
  ['S5', 'factor lock'],
  ['S6', 'chain'],
  ['S7', 'held'],
];

function scheduleFor(plan: Plan, subject: string, end: End): Schedule {
  if (plan === 'factor lock') return behindTheFactorLock(subject, end);
  return plan === 'chain' ? behindTheEndingsChain(end) : plainly(end);
}

/** Changes nothing; at S6 it takes alpha's audit chain as an ending would, and writes nothing. */
const nothing: End = async (database) => {
  await database.withBusiness(world.alpha, async (tx) => {
    await advisoryLock(tx, tx.businessId.toLowerCase());
  });
};

const runs = (plan: Plan, answer: 'good' | 'malformed'): boolean =>
  plan !== 'factor lock' || answer === 'good';

const AFTER = 'after the record transaction committed';
const ACTS = { malformed: providerRefusal('malformed', 'code') } as const;

/** What an answer ordered after the record transaction may be: the token, or the act's own refusal. */
async function expectAfter(posted: Posted, answer: 'good' | 'malformed', label: string) {
  if (answer === 'malformed') {
    const act = ACTS.malformed;
    expect(posted.status, label).toBe(statusOf(act.code));
    expect(posted.text, label).toBe(
      JSON.stringify({ refused: true, code: act.code, names: act.names, fixes: act.fixes }),
    );
    return;
  }
  expect([posted.status, Object.keys(posted.body)], label).toEqual([200, ['accessToken']]);
  expect(await doorAdmits(String(posted.body['accessToken'])), `${label}: the door`).toBe(false);
}

/** What an answer must be when the ending committed before the record transaction committed. */
async function expectBefore(posted: Posted, target: Target, label: string) {
  expect(posted.body['accessToken'], `${label}: a token left`).toBeUndefined();
  expect(posted.text, `${label}: the one standing refusal`).toBe(await refusalText());
  expect(await ended(target.sessionId), `${label}: the half-made sign-in is ended`).toBe(true);
  expect(logouts(), `${label}: one local sign-out at most`).toBeLessThanOrEqual(1);
}

const stepOf = async (target: Target, raced: CodeRace): Promise<Posted> =>
  await post(
    'factor',
    await tokenFor(target.subject, target.sessionId),
    { code: '123456' },
    OWN_PAGES,
    '',
    raced.via,
  );

describe.skipIf(serverUrl === undefined)('sign-in code step race: the stable controls', () => {
  for (const [stop, plan] of PLANS) {
    for (const [answer, reply] of ANSWERS.filter(([each]) => runs(plan, each))) {
      it(`with nothing ending, a ${answer} answer reaches ${stop} (${plan}) once and goes on as it would`, async () => {
        const target = await member();
        answerWith({ 'POST /factors/factor-one/verify': reply });
        const raced = racedCodeStep(stop, scheduleFor(plan, target.subject, nothing));
        const posted = await stepOf(target, raced);
        await raced.settled();
        expect(raced.reached(), STOPS[stop]).toBe(1);
        expect(raced.log.filter((each) => /^(lookup|business) \d /u.test(each))).toEqual(SEQUENCE);
        expect(raced.log[raced.log.indexOf(`stop ${stop}`) - 1]).toBe(ANCHORS[stop]);
        expect(raced.decided).toEqual(
          answer === 'good' ? [] : ['business 3: PROVIDER_ANSWER_INVALID'],
        );
        if (answer === 'good') {
          expect([posted.status, Object.keys(posted.body)]).toEqual([200, ['accessToken']]);
          expect(await doorAdmits(String(posted.body['accessToken']))).toBe(true);
        } else await expectAfter(posted, answer, 'control');
        expect(await ended(target.sessionId)).toBe(false);
      });
    }
  }
});

describe.skipIf(serverUrl === undefined)('sign-in code step race: against an ending', () => {
  for (const ending of ENDINGS) {
    for (const [stop, plan] of PLANS) {
      for (const [answer, reply] of ANSWERS.filter(([each]) => runs(plan, each))) {
        it(`${ending.label}, at ${stop} (${plan}), a ${answer} answer: nothing but the one refusal leaves unless the ending came after the record`, async () => {
          const target = await ending.target();
          answerWith({ 'POST /factors/factor-one/verify': reply });
          const raced = racedCodeStep(stop, scheduleFor(plan, target.subject, ending.end(target)));
          const posted = await stepOf(target, raced);
          const order = await raced.order(target.operation);
          const label = `${stop} (${plan}) | ${ending.label} | ${answer} | ${order}`;
          process.stdout.write(
            `race-row | ${label} | ${raced.row()} | ${posted.status} ${String(posted.body['code'] ?? Object.keys(posted.body).join(','))}\n`,
          );
          if (posted.status >= 500) {
            // The one 5xx owed: the provider's malformed answer, standing intact.
            expect([order, answer, posted.status], `${label}: a 5xx`).toEqual([
              AFTER,
              'malformed',
              502,
            ]);
          }
          if (order === AFTER) await expectAfter(posted, answer, label);
          else await expectBefore(posted, target, label);
        });
      }
    }
  }
});
