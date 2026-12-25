// SPDX-License-Identifier: AGPL-3.0-only
//
// A delegation's expiry moves only through `public.renew_delegation`
// (20261223100500_delegation_path, #3697), which copies it from the
// delegation's own live lease. The heartbeat calls it after renewing that
// lease; here it is called straight, with no code path in front.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { agentOwnedBy } from '../commands/fixture.ts';
import {
  createTask,
  liveWork,
  openSchedules,
  type Schedules,
} from '../runtime/schedules-harness.ts';
import { RENEW, expiryOf, mintKept } from './delegation-path-support.ts';

const serverUrl = databaseUrlFromEnvironment();

// eslint-disable-next-line max-lines-per-function -- one world and its one case
describe.skipIf(serverUrl === undefined)('a delegation is renewed only with its lease', () => {
  let s: Schedules;

  beforeAll(async () => {
    s = await openSchedules('delegation_renewal', 1_000_000);
  }, 180_000);

  afterAll(async () => {
    await s?.db.drop();
  });

  it('a renewal copies the live lease of that delegation, and nothing else moves it', async () => {
    const work = await liveWork(s, 'renewed', 2_000);
    const lease = String(work.picked['leaseId']);
    const held = String(work.picked['delegationId']);
    const renew = async (id: string, from: string): Promise<unknown> =>
      await s.db.app.withBusiness(s.business, async (tx) => {
        const [row] = await tx.query<{ readonly renewed: boolean }>(RENEW, [id, from]);
        return row?.renewed;
      });
    const move = async (to: string): Promise<void> => {
      await s.db.admin.execute(`update public.leases set expires_at = ${to} where id = $1`, [
        lease,
      ]);
    };
    await move(`acquired_at + interval '2 hours'`);
    expect(await renew(held, lease)).toBe(true);
    const [at] = await s.db.admin.execute<{ at: string }>(
      'select expires_at::text as at from public.leases where id = $1',
      [lease],
    );
    expect(await expiryOf(s, held)).toBe(at?.at);
    const unmoved = async (id: string): Promise<void> => {
      const before = await expiryOf(s, id);
      expect(await renew(id, lease)).toBe(false);
      expect(await expiryOf(s, id)).toBe(before);
    };
    // Another delegation, a lease past its lifetime, one that ran out, and a released one.
    await unmoved(
      await mintKept(s, {
        agent: await agentOwnedBy(s.db.app, s.business, s.decider.personId),
        person: s.decider.personId,
        minter: s.decider.actorId,
        task: await createTask(s, 'another'),
      }),
    );
    await move(`acquired_at + interval '9 hours'`);
    await unmoved(held);
    await move('clock_timestamp()');
    await unmoved(held);
    await s.db.admin.execute(
      `update public.leases set state = 'released', released_at = now(),
              expires_at = acquired_at + interval '1 hour' where id = $1`,
      [lease],
    );
    await unmoved(held);
  });
});
