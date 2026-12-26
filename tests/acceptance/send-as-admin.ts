// SPDX-License-Identifier: AGPL-3.0-only
//
// One call by a member of alpha who is an admin only while it runs, for an
// operation that serves owners and admins alone.

import { type Answer, type Caller, type World } from './world.ts';

/** Makes `caller` an admin of alpha, sends, and makes them a member again whatever came back. */
export async function sendAsAdmin(
  world: World,
  caller: Caller,
  send: () => Promise<Answer>,
): Promise<Answer> {
  const role = async (key: string) =>
    await world.db.admin.execute(
      'update public.memberships set role_key = $3 where business_id = $1 and person_id = $2',
      [world.alpha, caller.personId, key],
    );
  await role('admin');
  try {
    return await send();
  } finally {
    await role('member');
  }
}
