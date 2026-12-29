// SPDX-License-Identifier: AGPL-3.0-only
//
// Where the address an enquiry gives is no longer an answer (#3342): a client that was archived,
// an address that was retired from its contact, and one a person rejected. None of them takes the
// enquiry: it makes a lead of its own. Each is first shown to match, so none passes empty.

import { beforeAll, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import { bodyOf, enquiry, filed, mountIntake, post, RECORDED } from './enquiry-intake-world.ts';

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
async function sendFrom(email: unknown) {
  expect(await post(bodyOf(enquiry({ email })))).toEqual(RECORDED);
  const row = (await filed(email)).at(-1);
  return { client: row?.client_id, by: row?.matched_by };
}

const forget = async (email: unknown): Promise<void> => {
  await harness.world.db.admin.execute('delete from public.enquiries where email = $1', [email]);
};

describe.skipIf(serverUrl === undefined)('an address that is no longer an answer', () => {
  it.each([
    [
      'its client was archived',
      `update public.clients set archived_at = now(), archived_by_actor_id = created_by_actor_id
        where id = $1::uuid returning id`,
    ],
    [
      'it was retired from the contact',
      `update public.person_identifiers i
          set retired_at = now(), retired_by_actor_id = c.created_by_actor_id
         from public.record_links l
         join public.clients c on c.id = l.from_record_id
        where c.id = $1::uuid and l.ended_at is null and i.person_id = l.to_record_id
          and i.kind = 'email' returning i.id`,
    ],
    [
      'a person rejected it',
      `update public.person_identifiers i set review_state = 'rejected'
         from public.record_links l
        where l.from_record_id = $1::uuid and l.ended_at is null and i.person_id = l.to_record_id
          and i.kind = 'email' returning i.id`,
    ],
  ])('%s: the enquiry makes a lead of its own', async (_, statement) => {
    const { client, email } = await knownByContact();
    expect(await sendFrom(email)).toEqual({ client, by: 'email' });
    await forget(email);
    // The table and not its view, which shows an owner's connection no row: one row must change.
    expect(await harness.world.db.admin.execute(statement, [client])).toHaveLength(1);
    const after = await sendFrom(email);
    expect(after.by).toBe('new');
    expect(after.client).not.toBe(client);
  });
});
