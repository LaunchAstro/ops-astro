// SPDX-License-Identifier: AGPL-3.0-only
//
// The person who manages access in the scan's business, as staging's seed
// leaves one there: the scan login's grants are theirs to give (#3698). Not a suite.

import { randomUUID } from 'node:crypto';
import { asOwnerOf, insertFirstGrant } from '../../scripts/ops/first-grants.ts';
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import { asOwner } from '../support/as-owner.ts';

/** Plants the manager; answers their acting identity. */
export async function plantAccessManager(
  admin: AdminConnection,
  businessId: string,
): Promise<string> {
  const [personId, actorId] = [randomUUID(), randomUUID()];
  await asOwnerOf(admin, businessId, async (tx) => {
    await tx.query(
      'insert into public.people (business_id, id, display_name) values ($1, $2, $3)',
      [businessId, personId, 'Access Manager'],
    );
    await asOwner(
      tx,
      `insert into public.actors (business_id, id, kind, person_id) values ($1, $2, 'person', $3)`,
      [businessId, actorId, personId],
    );
    await insertFirstGrant(tx, { personId, actorId, collection: 'access', action: 'manage' });
  });
  return actorId;
}
