// SPDX-License-Identifier: AGPL-3.0-only

import { enrolCaller } from './cast.ts';
import type { Caller, World } from './world.ts';

/**
 * Who sends `time.team` (#3660, owner decision Q77): an admin of alpha who may read its
 * tasks. The cast's ada holds the admin's grants as a member, and the read refuses a member.
 */
export async function teamTimersCaller(world: Pick<World, 'db' | 'alpha'>): Promise<Caller> {
  const caller = await enrolCaller(world.db, world.alpha, 'alpha', 'timing-admin', {
    membership: true,
    actions: ['read'],
    collections: ['task'],
  });
  await world.db.admin.execute(
    `update public.memberships set role_key = 'admin' where business_id = $1 and person_id = $2`,
    [world.alpha, caller.personId],
  );
  return caller;
}

/** The capture audit's positive call: that admin reads who is timing what. */
export async function teamTimersCall(world: Pick<World, 'db' | 'alpha'>): Promise<{
  readonly name: 'time.team';
  readonly prefix: 'person';
  readonly token: Caller['token'];
  readonly body: Record<string, never>;
}> {
  const { token } = await teamTimersCaller(world);
  return { name: 'time.team', prefix: 'person', token, body: {} };
}
