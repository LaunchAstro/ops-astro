// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C39-C re-invite: a person whose client login was revoked is a contact again and is given a login under another address; the ended login's address stays held here and elsewhere, and a second revoke ends only the second login
/* eslint-disable max-lines-per-function -- each case keeps its steps in one place */
//
// The same person given a client login again after theirs was revoked. Once
// every login of theirs here has ended, they are the client's contact again:
// listed, their card corrected, invited. The address the ended login signs in
// with stays held, here and in every other business, so the new login goes
// out under another address on their card. A person with a live login is
// still not listed.

import { describe, expect, it } from 'vitest';
import {
  as,
  c,
  codeOf,
  inviteLogin,
  newClient,
  newContact,
  noDatabase,
  placed,
  readAs,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';
import { addressFor } from './c39-t-world.ts';
import { one } from './enrolment-accept-world.ts';
import { acceptedAt, cardAddress, contactsOf, revoked } from './c39-c-reinvite-world.ts';

useClientLoginWorld();

const listed = contactsOf;

/** The endings each of the person's logins has, by login, in the order they were made. */
const endingsPerLogin = async (personId: string): Promise<readonly number[]> =>
  (
    await w.db.admin.execute<{ n: number }>(
      `select (select count(*)::int from access_endings e
                where e.business_id = pl.business_id and e.login_id = pl.login_id) as n
         from person_logins pl join logins l on l.business_id = pl.business_id and l.id = pl.login_id
        where pl.person_id = $1
        order by l.created_at, l.id`,
      [personId],
    )
  ).map((row) => row.n);

describe.skipIf(noDatabase)("a client's login given again to the same person", () => {
  it('lists the person again once their login is revoked, and not while it is live', async () => {
    const at = await placed();
    expect(await listed(at)).toContain(at.personId);
    await acceptedAt(at);
    expect(await listed(at)).not.toContain(at.personId);
    expect(await revoked(at)).toBe('applied');
    expect(await listed(at)).toContain(at.personId);
  });

  it('refuses the address the ended login holds, and gives the login again under another', async () => {
    const at = await placed();
    await acceptedAt(at);
    expect(await revoked(at)).toBe('applied');
    expect(codeOf(await inviteLogin(c.admin, at))).toBe('LOGIN_HELD_ELSEWHERE');
    expect(await cardAddress(at, addressFor('again'))).toBe('applied');
    const second = await acceptedAt(at);
    expect(second.login.personId).toBe(at.personId);
    expect(await listed(at)).not.toContain(at.personId);
    const live = await readAs(c.admin, at.business, 'client_login.get', { clientId: at.clientId });
    expect(live).toMatchObject({ login: { state: 'active', personId: at.personId } });
  });

  it('keeps the ended login’s address held in another business after the card moves off it', async () => {
    const at = await placed();
    await acceptedAt(at);
    expect(await revoked(at)).toBe('applied');
    expect(await cardAddress(at, addressFor('moved'))).toBe('applied');
    const elsewhere = await newClient(w.bravo);
    const bea = await newContact(w.bravo, elsewhere, at.address);
    expect(codeOf(await inviteLogin(c.bravoAdmin, { clientId: elsewhere, personId: bea }))).toBe(
      'LOGIN_HELD_ELSEWHERE',
    );
    const team = await as(c.admin, 'invitation.create', {
      name: 'Ivy Invitee',
      email: at.address,
      role: 'member',
    });
    expect(codeOf(team)).toBe('UNIQUE_VALUE_TAKEN');
  });

  it('a second revoke ends the second login once, and owes nothing more for the first', async () => {
    const at = await placed();
    await acceptedAt(at);
    expect(await revoked(at)).toBe('applied');
    expect(await endingsPerLogin(at.personId)).toStrictEqual([1]);
    expect(await cardAddress(at, addressFor('again'))).toBe('applied');
    await acceptedAt(at);
    expect(await endingsPerLogin(at.personId)).toStrictEqual([1, 0]);
    expect(await revoked(at)).toBe('applied');
    expect(await endingsPerLogin(at.personId)).toStrictEqual([1, 1]);
    expect(
      await one('select count(*)::int as n from invitations where person_id = $1', [at.personId]),
    ).toStrictEqual({ n: 2 });
  });
});
