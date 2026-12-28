// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: its reason is in tests/db/suites-history.json
// S0-1g: the gated stop of production's worker and its forwarder (ticket S0-1).
//
// The promotion migrates only with production's worker unit stopped (S0-1), so
// a person stops it first. That stop is `scripts/ops/stop-production.mjs`:
// the operator gate answers first, then the service manager is asked to stop
// exactly the two named services with a fixed argument list, then the stop is
// recorded. An agent credential, a call under a delegation, a person without
// the key, a person holding it for one client only and another business's
// operator are each refused before the service manager is asked, and a refusal
// writes nothing: no record and no sign-in row. The service manager here is a
// fake on a PATH that holds no real docker, so no live service is touched.

import { rmSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { insertBusiness } from '../identity/fixture.ts';
import { STOP, CANARY, scratch, fake, spawn, untouched } from './service-stop.fixture.ts';

const serverUrl = databaseUrlFromEnvironment();

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('S0-1 gated stop, before any lookup', () => {
  // Runs the stop three times: 2.1 to 3.5 s on the hosted runner in October 2026,
  // against vitest's 5 s default, so it names its own.
  it('takes no argument: a caller cannot name a service, and nothing is asked', () => {
    for (const args of [['docker:prod-db'], ['--api', 'docker:prod-db'], ['ops-astro-api']]) {
      const at = fake();
      const result = spawn(STOP, args, { PATH: at.path, OPS_ASTRO_DEPLOYMENTS: at.records });
      expect(result.status, result.out).toBe(2);
      expect(result.out).toMatch(/takes no argument; it stops only production's worker unit/u);
      untouched(at);
    }
  }, 10_000);

  it('with no sign-in is refused and asks nothing of the machine', () => {
    const at = fake();
    const result = spawn(STOP, [], {
      PATH: at.path,
      OPS_ASTRO_DEPLOYMENTS: at.records,
      DATABASE_URL: 'postgres://nobody@127.0.0.1:1/never',
      DATABASE_ADMIN_URL: `postgres://owner:${CANARY}@127.0.0.1:1/never`,
    });
    expect(result.status, result.out).toBe(1);
    expect(result.out).toMatch(/REFUSED.*operations:manage/su);
    expect(result.out).not.toContain(CANARY);
    untouched(at);
  });

  it('flagged as an agent is refused before any lookup and asks nothing', () => {
    const at = fake();
    const result = spawn(STOP, [], {
      PATH: at.path,
      OPS_ASTRO_DEPLOYMENTS: at.records,
      OPS_ASTRO_AGENT: '1',
      OPS_ASTRO_TOKEN: CANARY,
      OPS_ASTRO_BUSINESS: 'alpha',
    });
    expect(result.status, result.out).toBe(1);
    expect(result.out).toMatch(/OPS_ASTRO_AGENT is set/u);
    expect(result.out).not.toContain(CANARY);
    untouched(at);
  });
});

// The refusals above name an address nothing listens on. Here the address is a
// live database of the business the caller names: still refused before any
// lookup, and nothing is written to it.
describe.skipIf(serverUrl === undefined)(
  'S0-1 gated stop, before any lookup, beside a live database',
  () => {
    let db: FreshDatabase | undefined;
    afterAll(async () => await db?.drop());

    it('with no sign-in or flagged as an agent, writes no sign-in row to it', async () => {
      const live = await createFreshDatabase({ part: 's01stop' });
      db = live;
      const business = await insertBusiness(live.app, 'alpha');
      const admin = new URL(serverUrl as string);
      admin.pathname = `/${live.name}`;
      const signIns = async (): Promise<number> =>
        await live.app.withBusiness(business, async (tx) => {
          const rows = await tx.query<{ n: number }>(
            'select count(*)::int as n from authentication_attempts where business_id = $1',
            [tx.businessId],
          );
          return rows[0]!.n;
        });
      for (const own of [{}, { OPS_ASTRO_AGENT: '1', OPS_ASTRO_TOKEN: CANARY }]) {
        const at = fake();
        // oxlint-disable-next-line no-await-in-loop -- one caller after the other
        const before = await signIns();
        const result = spawn(STOP, [], {
          PATH: at.path,
          OPS_ASTRO_DEPLOYMENTS: at.records,
          OPS_ASTRO_BUSINESS: 'alpha',
          DATABASE_URL: live.appUrl,
          DATABASE_ADMIN_URL: admin.toString(),
          ...own,
        });
        expect(result.status, result.out).toBe(1);
        expect(result.out).not.toContain(CANARY);
        untouched(at);
        // oxlint-disable-next-line no-await-in-loop -- one caller after the other
        expect(await signIns(), 'a refused stop wrote a sign-in row').toBe(before);
      }
    }, 60_000);
  },
);
