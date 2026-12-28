// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C39-C re-invite: a client login's standing stopped between its two reads while the login is revoked and its person given another login is refused as ended, never served on the new login's grants
//
// A client login's standing is read in two statements: the login, its ending,
// mapping and acting identity first, then the shares its person stands on.
// Under read committed the second sees what committed after the first. Here a
// standing is stopped between the two while the login is revoked, and, in one
// case, while its person is given another login whose grants the shares read
// would find. Let go, the ended login is refused as ended, never served on
// what its person was given after it ended. Every name and address is made up.

import { describe, expect, it } from 'vitest';
import { connect, type TenantQuery } from '../../packages/core-records/src/index.ts';
import { standingOf } from '../../packages/core-records/src/identity/index.ts';
import type { Member } from '../commands/fixture.ts';
import { noDatabase, placed, useClientLoginWorld, w, type Placed } from './c39-c-world.ts';
import { addressFor } from './c39-t-world.ts';
import { latch } from './enrolment-accept-world.ts';
import { acceptedAt, cardAddress, revoked } from './c39-c-reinvite-world.ts';
import { within } from './c39-c-race-world.ts';

useClientLoginWorld();

/** Text only the shares statement carries. */
const SHARES = "g.scope_kind <> 'business'";

/**
 * The login's standing, read on a connection of its own in a transaction that stops before the
 * shares statement until `letGo`: its answer (`applied` or the refusal's code), once let go.
 */
function stoppedAtShares(login: Member, at: Placed) {
  const [reached, gate] = [latch(), latch()];
  const db = connect(w.db.appUrl);
  const reading = db.withBusiness(at.business, async (tx) => {
    const paused: TenantQuery = {
      businessId: tx.businessId,
      query: async <Row>(text: string, parameters?: readonly unknown[]) => {
        if (text.includes(SHARES)) {
          reached.open();
          await gate.opened;
        }
        return await tx.query<Row>(text, parameters);
      },
    };
    const found = await standingOf(paused, login.presented, 'required');
    return 'refused' in found ? found.code : 'applied';
  });
  const answer = within(reading, 'standing').finally(async () => await db.close());
  return { answer, reached: within(reached.opened, 'reaching the shares read'), letGo: gate.open };
}

describe.skipIf(noDatabase)("a client login's standing read across a revoke", () => {
  it('refuses the login as ended when the revoke and its person’s next login commit between the two reads', async () => {
    const at = await placed();
    const first = await acceptedAt(at);
    const standing = stoppedAtShares(first.login, at);
    await standing.reached;
    expect(await revoked(at)).toBe('applied');
    expect(await cardAddress(at, addressFor('between'))).toBe('applied');
    const second = await acceptedAt(at);
    expect(second.login.personId).toBe(first.login.personId);
    standing.letGo();
    expect(await standing.answer).toBe('AUTH_ACCESS_ENDED');
  });

  it('answers a login revoked between the two reads as ended, not as never a member', async () => {
    const at = await placed();
    const first = await acceptedAt(at);
    const standing = stoppedAtShares(first.login, at);
    await standing.reached;
    expect(await revoked(at)).toBe('applied');
    standing.letGo();
    expect(await standing.answer).toBe('AUTH_ACCESS_ENDED');
  });
});
