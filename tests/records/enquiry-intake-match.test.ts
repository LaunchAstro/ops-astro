// SPDX-License-Identifier: AGPL-3.0-only
//
// Where the address an enquiry gives is no longer an answer (#3342): a client that was archived,
// an address that was retired from its contact, and one a person rejected. None of them takes the
// enquiry, and nor does one whose contact was taken away: it makes a lead of its own, with an
// earlier enquiry from it still filed there or not. Nor does one that two live clients have take
// it (#4247). Each is first shown to match, so none passes empty; and one that is an answer again
// matches again.

import { beforeAll, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import {
  bodyOf,
  deliveryId,
  enquiry,
  filed,
  mountIntake,
  post,
  RECORDED,
  type Sent,
} from './enquiry-intake-world.ts';

useClientsWorld();
beforeAll(async () => {
  if (serverUrl !== undefined) await mountIntake();
});

/**
 * A lead known by its contact's address alone: the enquiry that made it is taken away, as an
 * erasure does, so that no earlier message answers for the contact.
 */
async function knownByContact(): Promise<{ readonly client: string; readonly email: unknown }> {
  const data = enquiry();
  expect(await post(bodyOf(data))).toEqual(RECORDED);
  const [row] = await filed(data['email']);
  await harness.world.db.admin.execute('delete from public.enquiries where email = $1', [
    data['email'],
  ]);
  return { client: String(row?.client_id), email: data['email'] };
}

/** The client and the reason the newest enquiry from an address was filed with. */
async function sendFrom(email: unknown, more: Sent = {}) {
  expect(await post(bodyOf(enquiry({ ...more, email })))).toEqual(RECORDED);
  const row = (await filed(email)).at(-1);
  return { client: row?.client_id, by: row?.matched_by };
}

const forget = async (email: unknown): Promise<void> => {
  await harness.world.db.admin.execute('delete from public.enquiries where email = $1', [email]);
};

const ARCHIVE = `update public.clients
    set archived_at = now(), archived_by_actor_id = created_by_actor_id
  where id = $1::uuid returning id`;
const RETIRE = `update public.person_identifiers i
    set retired_at = now(), retired_by_actor_id = c.created_by_actor_id
   from public.record_links l
   join public.clients c on c.id = l.from_record_id
  where c.id = $1::uuid and l.ended_at is null and i.person_id = l.to_record_id
    and i.kind = 'email' and i.retired_at is null returning i.id`;
/** As `addContact` does when a contact is given an address it had before. */
const GIVE_BACK = `update public.person_identifiers i
    set retired_at = null, retired_by_actor_id = null
   from public.record_links l
  where l.from_record_id = $1::uuid and l.ended_at is null and i.person_id = l.to_record_id
    and i.kind = 'email' and i.retired_at is not null returning i.id`;

/** What a person does to the address or its client, each on one row. */
const GONE: readonly (readonly [what: string, statement: string])[] = [
  ['its client was archived', ARCHIVE],
  ['it was retired from the contact', RETIRE],
  [
    'a person rejected it',
    `update public.person_identifiers i set review_state = 'rejected'
       from public.record_links l
      where l.from_record_id = $1::uuid and l.ended_at is null and i.person_id = l.to_record_id
        and i.kind = 'email' returning i.id`,
  ],
  [
    'the contact who had it was taken away',
    `update public.record_links l
        set ended_at = now(), ended_by_actor_id = c.created_by_actor_id, is_main = false
       from public.clients c
      where c.id = $1::uuid and l.from_record_id = c.id and l.link_type = 'contact'
        and l.ended_at is null returning l.id`,
  ],
];

/** The table and not its view, which shows an owner's connection no row: one row must change. */
const change = async (statement: string, ...parameters: readonly unknown[]): Promise<void> => {
  expect(await harness.world.db.admin.execute(statement, parameters)).toHaveLength(1);
};

const live = describe.skipIf(serverUrl === undefined);

live('an address that is no longer an answer', () => {
  it.each(GONE)('%s: the enquiry makes a lead of its own', async (_, statement) => {
    const { client, email } = await knownByContact();
    expect(await sendFrom(email)).toEqual({ client, by: 'email' });
    await forget(email);
    await change(statement, client);
    const after = await sendFrom(email);
    expect(after.by).toBe('new');
    expect(after.client).not.toBe(client);
  });

  it.each(GONE)('%s: so it does with the earlier enquiry filed there', async (_, statement) => {
    const email = `kept-${deliveryId()}@example.invalid`;
    const { client } = await sendFrom(email);
    expect(await sendFrom(email)).toEqual({ client, by: 'email' });
    await change(statement, client);
    const after = await sendFrom(email);
    expect(after.by).toBe('new');
    expect(after.client).not.toBe(client);
    // The new lead is where it is known now.
    expect(await sendFrom(email)).toEqual({ client: after.client, by: 'email' });
  });
});

/** Two live clients whose contacts have one address now, and no message filed at either. */
async function sharedByTwo() {
  const { client, email } = await knownByContact();
  const other = await knownByContact();
  await change(
    `update public.person_identifiers i set value = $2, observed_value = $2
       from public.record_links l
      where l.from_record_id = $1::uuid and l.ended_at is null and i.person_id = l.to_record_id
        and i.kind = 'email' returning i.id`,
    other.client,
    email,
  );
  return { email, client, other: other.client };
}

live('an address two clients have', () => {
  it('joins neither of them: nobody guesses', async () => {
    const { email, client, other } = await sharedByTwo();
    // A business name nobody has and a number that says nothing: the address alone could answer.
    const first = await sendFrom(email, { phone: '07 0000 0000' });
    const next = await sendFrom(email, { phone: '07 0000 0000' });
    expect([first.by, next.by]).toEqual(['new', 'new']);
    expect(new Set([client, other, first.client, next.client]).size).toBe(4);
    const atEither = await harness.world.db.admin.execute(
      'select id from public.enquiries where client_id in ($1::uuid, $2::uuid)',
      [client, other],
    );
    expect(atEither).toEqual([]);
  });

  it('is the one’s that is left when the other is archived', async () => {
    const { email, client, other } = await sharedByTwo();
    await change(ARCHIVE, other);
    expect(await sendFrom(email)).toEqual({ client, by: 'email' });
  });
});

live('an address given back to its contact', () => {
  it('matches its client again', async () => {
    const { client, email } = await knownByContact();
    await change(RETIRE, client);
    const meanwhile = await sendFrom(email);
    expect(meanwhile.by).toBe('new');
    // The lead made meanwhile has the address too, and two that have it are no answer.
    await change(ARCHIVE, meanwhile.client);
    await change(GIVE_BACK, client);
    expect(await sendFrom(email)).toEqual({ client, by: 'email' });
  });
});
