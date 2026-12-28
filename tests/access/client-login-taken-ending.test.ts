// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: A client login the provider refused as taken is ended by the revoke like any other, first login or second: its person is a contact again, its bearer stays refused while the next login stands, and the endings loop settles it through the real adapter, banning our own user and never the address's holder
/* eslint-disable max-lines-per-function -- each case keeps its steps in one place */
//
// A client login the provider refused as `taken` (the address held there under
// another id) has its mapping switched off and can never sign in. Revoking it
// writes its access ending as for any other login, so its person is the
// client's contact again: listed, corrected and invited at another address.
// The endings loop settles that ending through the real adapter: a subject the
// provider never made answers 404 and is done, one it holds at another address
// is banned, and the user holding the address is never asked. The taken
// login's bearer stays refused at every door while the next login stands. A
// `taken` answer on a second login is ended the same way, beside the first
// login's ending, and a `taken` answer after the revoke changes nothing the
// revoke wrote. Every name and address is made up.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { retryOwedSteps } from '../../apps/endings/pass.ts';
import {
  settleLoginProvisions,
  type LoginProvider,
  type ProviderAnswer,
} from '../../packages/core-commands/src/index.ts';
import type { BusinessId } from '../../packages/core-records/src/index.ts';
import { signIn, useApiDoors } from './c39-c-api-doors.ts';
import {
  addressFor,
  as,
  c,
  codeOf,
  inviteLogin,
  noDatabase,
  placed,
  useClientLoginWorld,
  w,
  type Placed,
} from './c39-c-world.ts';
import { latch, one } from './enrolment-accept-world.ts';
import {
  acceptedAt,
  cardAddress,
  contactsOf,
  doorsFor,
  ENDED,
  revoked,
  STANDS,
} from './c39-c-reinvite-world.ts';
import { startUsersStandIn, type StandInUsers } from './provider-users-standin.ts';

useClientLoginWorld();
useApiDoors();

let standIn: StandInUsers;
beforeAll(async () => {
  standIn = await startUsersStandIn();
});
afterAll(async () => {
  await standIn?.close();
});

type Provision = { readonly id: string; readonly login_id: string; readonly subject: string };

const provisionOf = async (invitationId: string): Promise<Provision> =>
  await one<Provision>(
    `select p.id, p.login_id, l.subject from login_provisions p
       join logins l on l.business_id = p.business_id and l.id = p.login_id
      where p.invitation_id = $1`,
    [invitationId],
  );

/** One pass of the endings loop, through the real adapter pointed at the stand-in. */
const pass = async () => await retryOwedSteps(w.db.admin, w.db.app, standIn.provider, 0);

const mappingOf = async (loginId: string) =>
  await one<{ active: boolean }>('select active from person_logins where login_id = $1', [loginId]);

/** Each of the person's logins: its endings and whether they are settled, in the order made. */
const endingsPerLogin = async (personId: string) =>
  await w.db.admin.execute<{ endings: number; settled: boolean }>(
    `select (select count(*)::int from access_endings e
              where e.business_id = pl.business_id and e.login_id = pl.login_id) as endings,
            not exists (select 1 from access_endings e
                         where e.business_id = pl.business_id and e.login_id = pl.login_id
                           and (e.sessions_ended_at is null or e.login_deactivated_at is null))
              as settled
       from person_logins pl join logins l on l.business_id = pl.business_id and l.id = pl.login_id
      where pl.person_id = $1
      order by l.created_at, l.id`,
    [personId],
  );

/** `address` held at the provider by a user that is not ours; that user's id. */
function heldByAnother(address: string): string {
  const holder = randomUUID();
  standIn.users.set(address.toLowerCase(), holder);
  return holder;
}

/** Whether the provider was ever asked about `id`. */
const askedOf = (id: string): boolean => standIn.asked.some((path) => path.includes(id));

/** The revoke as the business's administrator: the endings it wrote. */
async function revokedWith(at: Placed): Promise<readonly string[]> {
  const answer = await as(c.admin, 'client_login.revoke', { clientId: at.clientId });
  expect(codeOf(answer)).toBe('applied');
  return ('detail' in answer ? answer.detail['endingIds'] : undefined) as readonly string[];
}

const done = async (): Promise<ProviderAnswer<void>> =>
  await Promise.resolve({ ok: true, value: undefined });

/** A further pass asks the provider nothing. */
async function quiet(): Promise<void> {
  const asked = standIn.asked.length;
  await pass();
  expect(standIn.asked.slice(asked)).toStrictEqual([]);
}

describe.skipIf(noDatabase)('a client login the provider refused as taken, revoked', () => {
  it('ends that login, so its person is a contact again, and its bearer stays refused while the next login stands', async () => {
    const at = await placed();
    const holder = heldByAnother(at.address);
    const first = await acceptedAt(at);
    const old = await provisionOf(first.invitationId);
    await pass();
    expect(await mappingOf(old.login_id)).toEqual({ active: false });
    expect(await contactsOf(at)).not.toContain(at.personId);

    expect(await revokedWith(at)).toHaveLength(1);
    expect(await endingsPerLogin(at.personId)).toEqual([{ endings: 1, settled: false }]);
    await pass();
    // The provider never made our subject: its ban answered 404, done.
    expect(await endingsPerLogin(at.personId)).toEqual([{ endings: 1, settled: true }]);
    expect(standIn.banned.has(old.subject)).toBe(false);
    expect(askedOf(holder)).toBe(false);
    await quiet();
    expect(await contactsOf(at)).toContain(at.personId);

    // Corrected and invited again: the second login is made and stands; the taken one never.
    expect(await cardAddress(at, addressFor('taken-again'))).toBe('applied');
    const second = await acceptedAt(at);
    await pass();
    const next = await provisionOf(second.invitationId);
    expect(await mappingOf(next.login_id)).toEqual({ active: true });
    expect(await contactsOf(at)).not.toContain(at.personId);
    expect(await doorsFor(first.login, at)).toStrictEqual(ENDED);
    expect(await doorsFor(second.login, at)).toStrictEqual(STANDS);
    expect(await signIn(first.login)).toStrictEqual({
      answer: 'AUTH_UNKNOWN_LOGIN',
      key: undefined,
      ended: true,
    });

    // The second login revoked: one settled ending per login, and the person listed again.
    expect(await revoked(at)).toBe('applied');
    await pass();
    expect(await endingsPerLogin(at.personId)).toEqual([
      { endings: 1, settled: true },
      { endings: 1, settled: true },
    ]);
    expect(standIn.banned.has(next.subject)).toBe(true);
    expect(await contactsOf(at)).toContain(at.personId);
  });

  it('bans our own user the provider holds at another address, and never the address’s holder', async () => {
    const at = await placed();
    const holder = heldByAnother(at.address);
    const first = await acceptedAt(at);
    const old = await provisionOf(first.invitationId);
    // Our subject is a user there, at an address of its own: the make still answers taken.
    standIn.users.set(addressFor('ours-elsewhere').toLowerCase(), old.subject);
    await pass();
    expect(await mappingOf(old.login_id)).toEqual({ active: false });

    expect(await revokedWith(at)).toHaveLength(1);
    await pass();
    expect(await endingsPerLogin(at.personId)).toEqual([{ endings: 1, settled: true }]);
    expect(standIn.banned.has(old.subject)).toBe(true);
    expect(standIn.banned.has(holder)).toBe(false);
    expect(askedOf(holder)).toBe(false);
    expect(standIn.users.get(at.address.toLowerCase())).toBe(holder);
    await quiet();
    expect(await contactsOf(at)).toContain(at.personId);
  });

  it('a second login refused as taken is ended beside the first, and its person invited again', async () => {
    const at = await placed();
    const first = await acceptedAt(at);
    await pass();
    expect(await revoked(at)).toBe('applied');
    await pass();
    expect(await endingsPerLogin(at.personId)).toEqual([{ endings: 1, settled: true }]);

    const corrected = addressFor('second-taken');
    expect(await cardAddress(at, corrected)).toBe('applied');
    heldByAnother(corrected);
    const second = await acceptedAt(at);
    await pass();
    const next = await provisionOf(second.invitationId);
    expect(await mappingOf(next.login_id)).toEqual({ active: false });
    expect(await contactsOf(at)).not.toContain(at.personId);

    const endingIds = await revokedWith(at);
    expect(endingIds).toHaveLength(1);
    expect(
      await one('select login_id from access_endings where id = $1', [endingIds[0]]),
    ).toStrictEqual({ login_id: next.login_id });
    await pass();
    expect(await endingsPerLogin(at.personId)).toEqual([
      { endings: 1, settled: true },
      { endings: 1, settled: true },
    ]);
    expect(await doorsFor(first.login, at)).toStrictEqual(ENDED);
    expect(await contactsOf(at)).toContain(at.personId);
    expect(await cardAddress(at, addressFor('third'))).toBe('applied');
    expect(codeOf(await inviteLogin(c.admin, at))).toBe('applied');
  });

  it('a taken answer arriving after the revoke leaves the one ending the revoke wrote', async () => {
    const at = await placed();
    const first = await acceptedAt(at);
    const provision = await provisionOf(first.invitationId);
    const [gate, asked] = [latch(), latch()];
    const inFlight: LoginProvider = {
      endSessions: done,
      deactivate: done,
      createUser: async () => {
        asked.open();
        await gate.opened;
        return { ok: true, value: 'taken' };
      },
    };
    const late = settleLoginProvisions(w.db.app, at.business as BusinessId, inFlight, {
      only: [provision.id],
    });
    await asked.opened;
    expect(await revoked(at)).toBe('applied');
    gate.open();
    await late;
    expect(await mappingOf(provision.login_id)).toEqual({ active: false });
    await pass();
    expect(await endingsPerLogin(at.personId)).toEqual([{ endings: 1, settled: true }]);
    expect(await contactsOf(at)).toContain(at.personId);
  });
});
