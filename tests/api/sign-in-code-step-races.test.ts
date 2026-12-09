// SPDX-License-Identifier: AGPL-3.0-only
//
// The sign-in code step racing an ending committed on another connection, at
// each of its stops (sign-in-code-step-race-points.ts): a member's access
// ended, and a client's one read share revoked, each against a good code and
// a verify answer that is not a session.
//
// The question each case asks: when the ending committed before the record
// transaction committed, does anything but the one wrong-password answer
// leave? An ending committed after it is ordered after the act, so the
// upgraded token (or the act's own provider refusal) may leave; then the door
// must refuse that token's very next call.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { providerRefusal } from '../../packages/core-commands/src/commands/account-factor-provider.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { statusOf } from '../../packages/core-records/src/register.ts';
import { advisoryLock, type Database } from '../../packages/core-records/src/tenancy/database.ts';
import { personPath, serverUrl } from '../acceptance/world.ts';
import { addClient } from '../commands/fixture.ts';
import { insertActor, insertLogin, insertMapping, insertPerson } from '../identity/fixture.ts';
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
import { logouts, plain, refusalText, useRacePools } from './sign-in-race-pools.ts';
import {
  answerWith,
  api,
  doorAdmits,
  ended,
  endingsBackdated,
  json,
  memberIn,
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

interface Target {
  readonly subject: string;
  readonly personId: string;
  readonly sessionId: string;
  /** The ending's operation, by which its place in the audit chain is found. */
  readonly operation: string;
  readonly grantId?: string;
}

/** Enrols and verifies `subject`'s authenticator factor in alpha through the real account routes. */
async function verifiedFactor(subject: string): Promise<void> {
  const token = await tokenFor(subject);
  const account = async (name: string, body: unknown): Promise<number> =>
    (
      await api.fetch(
        new Request(`http://api.test${personPath('alpha', `/account/factor/${name}`)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify(body),
        }),
      )
    ).status;
  expect(await account('enrol', {}), `${subject} enrols`).toBe(200);
  expect(await account('verify', { code: '123456' }), `${subject} verifies`).toBe(200);
  await endingsBackdated(subject);
}

const targetOf = (subject: string, personId: string, grantId?: string): Target => ({
  subject,
  personId,
  sessionId: randomUUID(),
  operation: randomUUID(),
  ...(grantId === undefined ? {} : { grantId }),
});

/** A member of alpha whose login holds a verified factor. */
async function member(): Promise<Target> {
  const subject = `code-race-${randomUUID()}`;
  const { personId } = await memberIn('alpha', subject);
  await verifiedFactor(subject);
  return targetOf(subject, personId);
}

/**
 * A client login of alpha: no membership, one live party-scoped client read
 * share, its factor verified through the real routes, and admitted by the
 * code step once, with nothing racing it, before any race.
 */
async function client(): Promise<Target> {
  const subject = `code-race-client-${randomUUID()}`;
  const clientId = randomUUID();
  await addClient(world.db.app, world.alpha, clientId, world.ada as never);
  const grantId = randomUUID();
  const personId = await world.db.app.withBusiness(world.alpha, async (tx) => {
    const person = await insertPerson(tx, 'code-race-client-contact');
    await insertActor(tx, person);
    await insertMapping(tx, await insertLogin(tx, subject), person, world.ada.actorId as string);
    await tx.query(
      `insert into public.grants (business_id, id, subject_kind, subject_id, scope_kind, scope_id,
                                  collection, action, granted_by_actor_id)
       values ($1, $2, 'person', $3, 'party', $4, 'client', 'read', $5)`,
      [tx.businessId, grantId, person, clientId, world.ada.actorId],
    );
    return person;
  });
  await verifiedFactor(subject);
  answerWith({ 'POST /factors/factor-one/verify': UPGRADING });
  const control = await post(
    'factor',
    await tokenFor(subject),
    { code: '123456' },
    OWN_PAGES,
    '',
    plain(),
  );
  expect([control.status, Object.keys(control.body)], 'the client is admitted').toEqual([
    200,
    ['accessToken'],
  ]);
  expect(await doorAdmits(String(control.body['accessToken'])), 'the door admits it').toBe(true);
  return targetOf(subject, personId, grantId);
}

/** One command by ada in alpha, through `database`; refused is a broken fixture. */
async function command(database: Database, request: Record<string, unknown>): Promise<void> {
  const result = await executeCommand(database, world.alpha, world.ada.presented, 'api', {
    ...request,
  } as never);
  if (isCommandRefusal(result))
    throw new Error(`the ending was refused: ${JSON.stringify(result)}`);
}

const ENDINGS = [
  {
    label: 'access.end of a member with a verified factor',
    target: member,
    end:
      (target: Target): End =>
      async (database) =>
        await command(database, {
          command: 'access.end',
          operationId: target.operation,
          holderId: target.personId,
        }),
  },
  {
    label: "a client login's one party-scoped read share revoked",
    target: client,
    end:
      (target: Target): End =>
      async (database) =>
        await command(database, {
          command: 'access.revoke',
          operationId: target.operation,
          grantId: target.grantId,
        }),
  },
] as const;

const ANSWERS: readonly (readonly ['good' | 'malformed', Reply])[] = [
  ['good', UPGRADING],
  ['malformed', json(200, { nothing: true })],
];

type Plan = 'held' | 'factor lock' | 'chain';
/** Each stop and how it is held; the factor lock is reached on a good answer only. */
const PLANS: readonly (readonly [Stop, Plan])[] = [
  ['S1', 'held'],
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
