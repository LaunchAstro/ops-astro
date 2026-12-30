// SPDX-License-Identifier: AGPL-3.0-only
//
// A second enquiry from a known phone number stands with the first (#3343): in whichever of the
// forms the number was typed, behind a known email and before a business name. A number two
// clients share, or one typed only to pass the form, is no answer, and a match changes nothing of
// the client. Every number is made up.

import { beforeAll, describe, expect, it } from 'vitest';
import { phoneForms } from '../../packages/core-records/src/index.ts';
import { serverUrl } from '../acceptance/world.ts';
import { createClient, harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import {
  bodyOf,
  enquiry,
  filed,
  mountIntake,
  post,
  RECORDED,
  stored,
  type Sent,
} from './enquiry-intake-world.ts';

const live = describe.skipIf(serverUrl === undefined);
useClientsWorld();
beforeAll(async () => {
  if (serverUrl !== undefined) await mountIntake();
});

/** Send one enquiry; the client it was filed at, and why. */
async function send(change: Sent = {}) {
  const data = enquiry(change);
  expect(await post(bodyOf(data))).toEqual(RECORDED);
  const row = (await filed(data['email'])).at(-1);
  return { client: row?.client_id, by: row?.matched_by };
}

describe('the forms of a number', () => {
  it('are one set for an Australian number, however it was typed', () => {
    const forms = ['0712345609', '+61712345609', '61712345609'];
    for (const typed of ['07 1234 5609', '(07) 1234-5609', '+61 7 1234 5609', '61712345609']) {
      expect(phoneForms(typed), typed).toEqual(forms);
    }
  });

  it('are the number itself for another country, and none for one that says nothing', () => {
    expect(phoneForms('+64 9 123 4567')).toEqual(['+6491234567']);
    for (const typed of [
      '',
      'Call after 5',
      '1234 567',
      '07 0000 0000',
      '+61 7 0000 0000',
      '61700000000',
      '61 7 4444 4444',
      '1234567890',
      '07 1234 5678',
      '+61 7 1234 5678',
    ]) {
      expect(phoneForms(typed), typed).toEqual([]);
    }
  });
});

live('an enquiry from a known phone', () => {
  it('is filed at its client in either form, and touches no fact, contact or address', async () => {
    const first = await send({ phone: '07 1234 5601' });
    expect(first.by).toBe('new');
    const tables = ['clients', 'records', 'record_links', 'people', 'person_identifiers'];
    const before = await stored(tables);
    expect(await send({ phone: '+61 7 1234 5601' })).toEqual({ client: first.client, by: 'phone' });
    expect(await send({ phone: '(07) 1234-5601' })).toEqual({ client: first.client, by: 'phone' });
    expect(await stored(tables)).toEqual(before);
  });

  it('goes to the known email’s client first, and before one of the business name', async () => {
    const byPhone = await send({ phone: '07 1234 5602' });
    const email = 'known-first@example.invalid';
    const byEmail = await send({ email });
    expect(await send({ email, phone: '07 1234 5602' })).toEqual({
      client: byEmail.client,
      by: 'email',
    });
    const business = 'Named By Hand Pty Ltd';
    const named = await createClient(business);
    expect(await send({ business })).toEqual({ client: named, by: 'name' });
    expect(await send({ business, phone: '07 1234 5602' })).toEqual({
      client: byPhone.client,
      by: 'phone',
    });
  });
});

live('a phone that is no answer', () => {
  it('one typed only to pass the form joins nobody', async () => {
    const sent = [];
    // The country's form first: were it let through, the second would meet one client, not two.
    for (const phone of ['+61 7 0000 0000', '+61 7 0000 0000', '07 0000 0000', '07 0000 0000']) {
      // oxlint-disable-next-line no-await-in-loop -- one after another, each could meet the last
      sent.push(await send({ phone }));
    }
    expect(sent.map((one) => one.by)).toEqual(['new', 'new', 'new', 'new']);
    expect(new Set(sent.map((one) => one.client)).size).toBe(4);
  });

  it('one two clients share joins neither', async () => {
    const phone = '07 1234 5603';
    const one = await send({ phone });
    const two = await send();
    const shared = await harness.world.db.admin.execute(
      `update public.person_identifiers i set value = '0712345603', observed_value = $2
         from public.record_links l
        where l.from_record_id = $1::uuid and l.ended_at is null and i.person_id = l.to_record_id
          and i.kind = 'phone' returning i.id`,
      [two.client, phone],
    );
    expect(shared).toHaveLength(1);
    const third = await send({ phone });
    expect(third.by).toBe('new');
    expect([one.client, two.client]).not.toContain(third.client);
  });
});

live('a phone that no longer answers', () => {
  it.each([
    [
      'of an archived client',
      '07 1234 5604',
      `update public.clients set archived_at = now(), archived_by_actor_id = created_by_actor_id
        where id = $1::uuid returning id`,
    ],
    [
      'retired from its contact',
      '07 1234 5605',
      `update public.person_identifiers i
          set retired_at = now(), retired_by_actor_id = c.created_by_actor_id
         from public.record_links l
         join public.clients c on c.id = l.from_record_id
        where c.id = $1::uuid and l.ended_at is null and i.person_id = l.to_record_id
          and i.kind = 'phone' returning i.id`,
    ],
    [
      'a person rejected',
      '07 1234 5606',
      `update public.person_identifiers i set review_state = 'rejected'
         from public.record_links l
        where l.from_record_id = $1::uuid and l.ended_at is null and i.person_id = l.to_record_id
          and i.kind = 'phone' returning i.id`,
    ],
  ])('one %s makes a lead of its own', async (_, phone, statement) => {
    const { client } = await send({ phone });
    expect(await send({ phone })).toEqual({ client, by: 'phone' });
    // The table and not its view, which shows an owner's connection no row: one row must change.
    expect(await harness.world.db.admin.execute(statement, [client])).toHaveLength(1);
    const after = await send({ phone });
    expect(after.by).toBe('new');
    expect(after.client).not.toBe(client);
  });
});
