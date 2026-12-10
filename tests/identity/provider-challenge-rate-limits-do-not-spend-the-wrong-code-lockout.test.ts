// SPDX-License-Identifier: AGPL-3.0-only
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
      expect(refused).toMatchObject({ code: 'PROVIDER_ANSWER_INVALID' });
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
