// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: codes that never reach provider verification spend no wrong-code allowance, while actual verification faults remain counted
/* oxlint-disable require-await -- Fetch fakes keep the asynchronous provider contract, including rejected promises. */
import { createHash, randomUUID } from 'node:crypto';
import { settleUnsent } from '../../packages/core-commands/src/commands/account-factor-checks.ts';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createGoTrueFactors } from '../../apps/api/auth/factors.ts';
import {
  removeSecondFactor,
  verifySecondFactor,
} from '../../packages/core-commands/src/commands/account-factor.ts';
import { liveFactor } from '../../packages/core-records/src/identity/second-factor.ts';
import type { BusinessId } from '../../packages/core-records/src/tenancy/database.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { insertBusiness } from './fixture.ts';
import { factorCaller } from './factor-lock-wait-fixture.ts';

const live = databaseUrlFromEnvironment() !== undefined;
let db: FreshDatabase;
let business: BusinessId;
beforeAll(async () => {
  if (!live) return;
  db = await createFreshDatabase({ part: 'challengecount' });
  business = await insertBusiness(db.app, 'challenge-lockout');
}, 180_000);
afterAll(async () => {
  await db?.drop();
});

it.skipIf(!live).each(['verify', 'remove'] as const)(
  'challenge rate limits during %s leave the factor unchanged and spend no wrong code',
  async (act) => {
    const { caller, person } = await factorCaller(db, business, true);
    const snapshot = () =>
      db.app.withBusiness(business, (tx) => liveFactor(tx, person, caller.presented.subject));
    const before = await snapshot();
    const challengePaths: string[] = [];
    const verifyPaths: string[] = [];
    let rateLimited = true;
    const provider = createGoTrueFactors({
      baseUrl: 'http://provider.invalid',
      fetch: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith('/challenge')) {
          challengePaths.push(path);
          return rateLimited
            ? Response.json({ code: 'over_request_rate_limit' }, { status: 429 })
            : Response.json({ id: 'valid-challenge' });
        }
        if (path.endsWith('/verify')) {
          verifyPaths.push(path);
          return Response.json({
            access_token: 'proved-access',
            refresh_token: 'proved-refresh',
            expires_in: 3600,
          });
        }
        throw new Error(`unexpected provider request: ${path}`);
      },
    });
    const command = act === 'verify' ? verifySecondFactor : removeSecondFactor;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop
      const refused = await command(caller, { code: '123456' }, provider);
      expect(refused).toMatchObject({ code: 'PROVIDER_ANSWER_INVALID', names: ['unsent'] });
    }
    expect(challengePaths).toHaveLength(6);
    expect(verifyPaths).toEqual([]);
    expect(await snapshot()).toEqual(before);
    rateLimited = false;
    const answer = await verifySecondFactor(caller, { code: '123456' }, provider);
    expect(answer).toMatchObject({ accessToken: 'proved-access' });
    expect(challengePaths).toHaveLength(7);
    expect(verifyPaths).toHaveLength(1);
  },
);

it.skipIf(!live)(
  'unsent settlement is once per reserved attempt and never settles another login',
  async () => {
    const { caller } = await factorCaller(db, business, true);
    const { caller: other } = await factorCaller(db, business, true);
    const provider = createGoTrueFactors({
      baseUrl: 'http://provider.invalid',
      fetch: async (input) =>
        new URL(String(input)).pathname.endsWith('/challenge')
          ? Response.json({ id: 'valid-challenge' })
          : Response.json({}, { status: 429 }),
    });
    expect(await verifySecondFactor(caller, { code: '123456' }, provider)).toMatchObject({
      code: 'SECOND_FACTOR_INVALID',
    });
    const digest = createHash('sha256').update(caller.presented.subject).digest('hex');
    const sent = await db.app.withBusiness(business, (tx) =>
      tx.query<{ attempt: string }>(
        "select attempt from ops.second_factor_codes where subject_digest = $1 and state = 'sent'",
        [digest],
      ),
    );
    const attempt = sent[0]!.attempt;
    const states = () =>
      db.app.withBusiness(business, (tx) =>
        tx.query<{ subject_digest: string; state: string }>(
          'select subject_digest, state from ops.second_factor_codes where attempt = $1 order by state',
          [attempt],
        ),
      );
    await settleUnsent(other, attempt);
    expect(await states()).toEqual([{ subject_digest: digest, state: 'sent' }]);
    const absent = randomUUID();
    await settleUnsent(caller, absent);
    expect(
      await db.app.withBusiness(business, (tx) =>
        tx.query('select state from ops.second_factor_codes where attempt = $1', [absent]),
      ),
    ).toEqual([]);
    await Promise.all([settleUnsent(caller, attempt), settleUnsent(caller, attempt)]);
    expect(await states()).toEqual([
      { subject_digest: digest, state: 'answered' },
      { subject_digest: digest, state: 'sent' },
    ]);
  },
);
