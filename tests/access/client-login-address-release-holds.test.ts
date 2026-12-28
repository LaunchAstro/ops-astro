// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Forced schedules for the holds on an ended client login's address: a re-invite is refused until the release's transaction commits the mapping off, then applied; two businesses inviting the let-go address at once leave one pending and one refused in either lock order; the new link accepted twice seats one login made once
/* eslint-disable max-lines-per-function -- each schedule keeps its steps in one place */
//
// Forced schedules between letting an ended client login's address go and the
// invitations that read the address's hold. A re-invite never waits on the
// release: until the release's own transaction commits the mapping off it is
// refused, and after it is applied. An ending reopened while the release waits
// for the mapping's row is seen once the row is taken. Once let go, the address is one
// business's to give again: two businesses inviting it at once take the
// address's lock in turn, the first is pending and the second refused, in
// either order, and the business that did not win stays refused while the
// winner's login holds it. The new link accepted twice at once seats one
// login, which the provider makes once. Every name and address is made up.

import { describe, expect, it } from 'vitest';
import { releaseEndedAddresses } from '../../packages/core-commands/src/index.ts';
import type { BusinessId } from '../../packages/core-records/src/index.ts';
import {
  c,
  codeOf,
  enrol,
  inviteLogin,
  invitedLogin,
  newClient,
  newContact,
  noDatabase,
  placed,
  send,
  useClientLoginWorld,
  w,
  type Placed,
} from './c39-c-world.ts';
import { one } from './enrolment-accept-world.ts';
import { linkIn } from './c39-t-world.ts';
import {
  act,
  addressKey,
  enrolOn,
  holding,
  twoConnections,
  until,
  within,
} from './c39-c-race-world.ts';
import {
  endedAndSettled,
  holderOf,
  mappingOf,
  pass,
  provider,
  provisionOf,
  released,
  useProviderStandIn,
} from './client-login-address-release-world.ts';

useClientLoginWorld();
useProviderStandIn();

/** Alpha's ended login on `at`, let go; and bravo's client with a contact at the same address. */
async function letGoWithBravoWaiting(at: Placed): Promise<Placed> {
  await endedAndSettled(at);
  await pass();
  const clientId = await newClient(w.bravo);
  const personId = await newContact(w.bravo, clientId, at.address);
  return { business: w.bravo, clientId, personId, address: at.address };
}

/** `client_login.invite` for `at` as its business's administrator, on a connection of its own. */
const invitingOn = (database: Parameters<typeof act>[0], at: Placed) =>
  act(
    database,
    at.business,
    at.business === w.bravo ? c.bravoAdmin : c.admin,
    'client_login.invite',
    {
      clientId: at.clientId,
      contactRecordId: at.personId,
    },
  );

describe.skipIf(noDatabase)("the holds on an ended client login's address, raced", () => {
  it('a re-invite while the release is stopped before its commit is refused, then applied after', async () => {
    const at = await placed();
    const first = await endedAndSettled(at);
    // Another connection holds the mapping's row: the release's update waits on it.
    const held = await holding(
      at.business,
      'select 1 from person_logins where business_id = $1 and login_id = $2 for update',
      [at.business, first.login_id],
    );
    // The release on a connection of its own, as the endings loop's is: the re-invite never
    // queues behind it in this process.
    await twoConnections(async (own) => {
      const releasing = releaseEndedAddresses(own, at.business as BusinessId, provider().provider, {
        lockWaitMs: 20_000,
      });
      await until('row', 1, 'the release waits on the mapping row');
      expect(holderOf(at.address)).toEqual({ banned: false });
      expect(codeOf(await inviteLogin(c.admin, at))).toBe('LOGIN_HELD_ELSEWHERE');
      await held.release();
      expect(await within(releasing, 'the release')).toMatchObject({ settled: 1, faults: 0 });
    });
    expect(await mappingOf(first.login_id)).toEqual({ active: false });
    expect(codeOf(await inviteLogin(c.admin, at))).toBe('applied');
  });

  it('an ending reopened while the release waits on the mapping row keeps the mapping until a later pass', async () => {
    const at = await placed();
    const first = await endedAndSettled(at);
    const held = await holding(
      at.business,
      'select 1 from person_logins where business_id = $1 and login_id = $2 for update',
      [at.business, first.login_id],
    );
    await twoConnections(async (own) => {
      const releasing = releaseEndedAddresses(own, at.business as BusinessId, provider().provider, {
        lockWaitMs: 20_000,
      });
      await until('row', 1, 'the release waits on the mapping row');
      // As a late made answer reopens it, committed while the release waits.
      await w.db.admin.execute(
        `update access_endings set sessions_ended_at = null, login_deactivated_at = null
          where login_id = $1`,
        [first.login_id],
      );
      await held.release();
      expect(await within(releasing, 'the release')).toMatchObject({ settled: 0, faults: 0 });
    });
    expect(await mappingOf(first.login_id)).toEqual({ active: true });
    expect(codeOf(await inviteLogin(c.admin, at))).toBe('LOGIN_HELD_ELSEWHERE');
    await pass();
    expect(await mappingOf(first.login_id)).toEqual({ active: false });
    expect(codeOf(await inviteLogin(c.admin, at))).toBe('applied');
  });

  it('a release the provider did whose local step ran out of its wait is finished by the next pass', async () => {
    const at = await placed();
    const first = await endedAndSettled(at);
    const held = await holding(
      at.business,
      'select 1 from person_logins where business_id = $1 and login_id = $2 for update',
      [at.business, first.login_id],
    );
    try {
      const report = await releaseEndedAddresses(
        w.db.app,
        at.business as BusinessId,
        provider().provider,
        {
          lockWaitMs: 200,
        },
      );
      expect(report).toMatchObject({ attempted: 1, settled: 0, owed: 1, faults: 1 });
    } finally {
      await held.release();
    }
    expect(holderOf(released(first.subject))).toEqual({ id: first.subject, banned: true });
    expect(await mappingOf(first.login_id)).toEqual({ active: true });
    expect(codeOf(await inviteLogin(c.admin, at))).toBe('LOGIN_HELD_ELSEWHERE');
    expect(await pass()).toMatchObject({ faults: 0 });
    expect(await mappingOf(first.login_id)).toEqual({ active: false });
    expect(codeOf(await inviteLogin(c.admin, at))).toBe('applied');
  });

  for (const firstIn of ['alpha', 'bravo'] as const) {
    it(`two businesses inviting the let-go address at once, ${firstIn} first: one pending, one refused`, async () => {
      const alpha = await placed();
      const bravo = await letGoWithBravoWaiting(alpha);
      const [winner, loser] = firstIn === 'alpha' ? [alpha, bravo] : [bravo, alpha];
      const lock = await addressKey(w.alpha, alpha.address.toLowerCase());
      const answers = await twoConnections(async (a, b) => {
        const won = invitingOn(a, winner);
        await until('advisory', 1, `${firstIn} waits on the address`);
        const lost = invitingOn(b, loser);
        await until('advisory', 2, 'the other business waits behind it');
        await lock.release();
        return await within(Promise.all([won, lost]), 'two invites');
      });
      expect(answers.map((answer) => codeOf(answer))).toStrictEqual([
        'applied',
        'LOGIN_HELD_ELSEWHERE',
      ]);
      // The winner's own pending invitation, sent and accepted.
      const invitationId = String((answers[0] as { recordId?: unknown }).recordId);
      expect(await send(invitationId, winner.business)).toMatchObject({ ok: true });
      expect((await enrol(linkIn(w.provider.outbox.at(-1)?.body).token)).status).toBe(200);
      await pass();
      const made = await provisionOf(invitationId);
      expect(holderOf(alpha.address)).toEqual({ id: made.subject, banned: false });
      expect(
        codeOf(await inviteLogin(loser.business === w.bravo ? c.bravoAdmin : c.admin, loser)),
      ).toBe('LOGIN_HELD_ELSEWHERE');
    });
  }

  it('the new link accepted twice at once seats one login, which the provider makes once', async () => {
    const at = await placed();
    await endedAndSettled(at);
    await pass();
    const { invitationId, token } = await invitedLogin(at);
    const statuses = await twoConnections(
      async (a, b) =>
        await within(Promise.all([enrolOn(a, token), enrolOn(b, token)]), 'two accepts'),
    );
    expect(statuses.toSorted()).toStrictEqual([200, 401]);
    const made = await provisionOf(invitationId);
    const asked = provider().asked.length;
    await pass();
    expect(
      provider()
        .asked.slice(asked)
        .filter((path) => path === 'POST /admin/users'),
    ).toHaveLength(1);
    expect(holderOf(at.address)).toEqual({ id: made.subject, banned: false });
    expect(
      await one(
        `select (select count(*)::int from person_logins where person_id = $1 and active) as live,
                (select count(*)::int from login_provisions p join invitations i
                    on i.business_id = p.business_id and i.id = p.invitation_id
                  where i.person_id = $1) as provisions,
                (select count(*)::int from actors
                  where person_id = $1 and kind = 'person' and active) as actors`,
        [at.personId],
      ),
    ).toEqual({ live: 1, provisions: 2, actors: 1 });
  });
});
