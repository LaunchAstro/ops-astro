// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- each case keeps its steps in one place */
//
// The same person given a client login again after theirs was revoked. Once
// every login of theirs here has ended, they are the client's contact again:
// listed, their card corrected, invited. The address the ended login signs in
// with stays held, here and in every other business, so the new login goes
// out under another address on their card. A person with a live login is
// still not listed. The client list names the main contact all the way
// through, as it only shows the name.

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
  type Placed,
} from './c39-c-world.ts';
import { addressFor } from './c39-t-world.ts';
import { one } from './enrolment-accept-world.ts';
import {
  acceptedAt,
  cardAddress,
  contactsOf,
  revoked,
  teamReaches,
} from './c39-c-reinvite-world.ts';

useClientLoginWorld();

const listed = contactsOf;

/** The main contact the client list names for the client, as its administrator reads it. */
const named = async (at: Placed): Promise<string | null | undefined> => {
  await teamReaches(at);
  const read = await readAs(c.admin, at.business, 'client.board');
  expect(codeOf(read), 'client.board').toBe('applied');
  const { clients } = read as unknown as {
    readonly clients: readonly { readonly clientId: string; readonly mainContact: string | null }[];
  };
  return clients.find((each) => each.clientId === at.clientId)?.mainContact;
};

/** A client whose one contact is its main contact. */
const placedAsMain = async (): Promise<Placed> => {
  const at = await placed();
  await teamReaches(at);
  const made = await as(c.admin, 'record.set_main_contact', {
    recordId: at.clientId,
    contactRecordId: at.personId,
  });
  expect(codeOf(made), 'record.set_main_contact').toBe('applied');
  return at;
};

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

  it('names the main contact in the client list before, during and after their login', async () => {
    const at = await placedAsMain();
    expect(await named(at)).toBe('Casey Contact');
    await acceptedAt(at);
    expect(await named(at), 'with a live login').toBe('Casey Contact');
    expect(await revoked(at)).toBe('applied');
    expect(await named(at), 'once the login has ended').toBe('Casey Contact');
  });

  it('names nobody in the client list with no main contact, or with a teammate marked as one', async () => {
    expect(await named(await placed())).toBeNull();
    const at = await placedAsMain();
    await w.db.admin.execute(
      `insert into memberships (business_id, id, person_id, role_key, active)
       values ($1, gen_random_uuid(), $2, 'member', true)`,
      [at.business, at.personId],
    );
    expect(await named(at)).toBeNull();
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
