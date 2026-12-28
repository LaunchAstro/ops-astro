// SPDX-License-Identifier: AGPL-3.0-only
//
// Website enquiries become leads (#3342, #3343): a signed message makes one lead with its source,
// its contact and every answer; a repeat is recorded once; a second enquiry is filed beside the
// first and never lost; and a client that exists already is not changed by a stranger's words.

import { beforeAll, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { as, createClient, harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import {
  ALREADY,
  bodyOf,
  deliveryId,
  enquiry,
  filed,
  intake,
  mountIntake,
  post,
  RECORDED,
  sign,
  stored,
} from './enquiry-intake-world.ts';

const live = describe.skipIf(serverUrl === undefined);
useClientsWorld();
beforeAll(async () => {
  if (serverUrl !== undefined) await mountIntake();
});

const recordOf = async (recordId: string) => (await as('/record/get', { recordId })).body;
/** What a match must leave alone: the client, its facts, its contacts and their addresses. */
const CLIENT_TABLES = [
  'clients',
  'records',
  'record_links',
  'people',
  'person_identifiers',
  'record_field_changes',
];

live('an enquiry makes one lead', () => {
  it('with its stage, source and contact, written by the business’s worker', async () => {
    const data = enquiry();
    expect(await post(bodyOf(data))).toEqual(RECORDED);
    const [row, ...more] = await filed(data['email']);
    expect(more).toEqual([]);
    expect(row).toMatchObject({ client: data['business'], matched_by: 'new' });
    const body = await recordOf(String(row?.client_id));
    expect(JSON.stringify(body['record'])).toContain('Google Ads');
    expect(JSON.stringify(body['record'])).toContain('Lead');
    expect(body['contacts']).toMatchObject([
      { name: data['name'], email: data['email'], phone: data['phone'], isMain: true },
    ]);
    const { admin } = harness.world.db;
    expect(
      await admin.execute(
        `select a.kind, e.outcome from public.audit_events e join public.actors a on a.id = e.actor_id
          where e.command = 'enquiry.record' and e.subject_record_id = $1::uuid`,
        [row?.client_id],
      ),
    ).toEqual([{ kind: 'worker', outcome: 'applied' }]);
    expect(
      await admin.execute(
        `select distinct source_system, review_state from public.person_identifiers
          where observed_value = $1`,
        [data['email']],
      ),
    ).toEqual([{ source_system: 'website_enquiry', review_state: 'observed' }]);
  });

  it('under the person’s name when no business is given', async () => {
    const data = enquiry({ business: '' });
    expect(await post(bodyOf(data))).toEqual(RECORDED);
    expect(await filed(data['email'])).toMatchObject([{ client: data['name'] }]);
  });
});

live('an enquiry the lead cannot hold as typed', () => {
  it('with a phone the card refuses: the lead is there, and the phone as typed on the enquiry', async () => {
    for (const phone of ['Call after 5', '03 9000 0000 ext 2']) {
      const data = enquiry({ phone });
      // oxlint-disable-next-line no-await-in-loop -- each phone on its own line
      expect(await post(bodyOf(data)), phone).toEqual(RECORDED);
      // oxlint-disable-next-line no-await-in-loop
      const [row] = await filed(data['email']);
      expect(row).toMatchObject({ phone, matched_by: 'new' });
      // oxlint-disable-next-line no-await-in-loop
      const { contacts } = await recordOf(String(row?.client_id));
      expect(contacts).toMatchObject([{ email: data['email'], phone: null }]);
    }
  });

  it('with an emoji cut in half at the end, and a NUL: both replaced, nothing lost', async () => {
    const data = enquiry({ message: 'Hello \u{1F600}'.slice(0, -1), page: '/con\0tact' });
    expect(await post(bodyOf(data))).toEqual(RECORDED);
    expect(await filed(data['email'])).toMatchObject([{ message: 'Hello \u{FFFD}' }]);
  });
});

live('a repeat enquiry is never lost and never written twice', () => {
  it('the same message twice, one after another, is one row and 200 both times', async () => {
    const data = enquiry();
    const raw = bodyOf(data);
    const id = deliveryId();
    expect(await post(raw, sign(raw, id))).toEqual(RECORDED);
    const before = await stored();
    expect(await post(raw, sign(raw, id))).toEqual(ALREADY);
    expect(await stored()).toEqual(before);
  });

  it('and five at once are one row', async () => {
    const data = enquiry();
    const raw = bodyOf(data);
    const id = deliveryId();
    const answers = await Promise.all(
      Array.from({ length: 5 }, async () => await post(raw, sign(raw, id))),
    );
    expect(answers.map((one) => one.text).toSorted()).toEqual([
      ...Array.from({ length: 4 }, () => ALREADY.text),
      RECORDED.text,
    ]);
    expect(await filed(data['email'])).toHaveLength(1);
  });

  it('edited and sent again: both stand on one lead, the first as it was', async () => {
    const data = enquiry({ message: 'First words.' });
    expect(await post(bodyOf(data))).toEqual(RECORDED);
    expect(await post(bodyOf({ ...data, message: 'Second words.' }))).toEqual(RECORDED);
    const rows = await filed(data['email']);
    expect(rows.map((row) => row.message)).toEqual(['First words.', 'Second words.']);
    expect(new Set(rows.map((row) => row.client_id)).size).toBe(1);
  });
});

live('an enquiry that meets one already there', () => {
  it('another person’s enquiry id joins nothing and changes nothing of theirs', async () => {
    const first = enquiry();
    expect(await post(bodyOf(first))).toEqual(RECORDED);
    const mine = await filed(first['email']);
    const second = enquiry({ enquiryId: first['enquiryId'] });
    expect(await post(bodyOf(second))).toEqual(RECORDED);
    expect(await filed(first['email'])).toEqual(mine);
    expect((await filed(second['email']))[0]?.client_id).not.toBe(mine[0]?.client_id);
  });

  it('a known email or business name is filed there and touches no fact, contact or address', async () => {
    const first = enquiry();
    expect(await post(bodyOf(first))).toEqual(RECORDED);
    const [home] = await filed(first['email']);
    const before = await stored(CLIENT_TABLES);
    const byEmail = enquiry({ email: String(first['email']).toUpperCase(), source: 'direct' });
    const byName = enquiry({ business: String(first['business']).toUpperCase(), source: 'direct' });
    expect(await post(bodyOf(byEmail))).toEqual(RECORDED);
    expect(await post(bodyOf(byName))).toEqual(RECORDED);
    expect(await stored(CLIENT_TABLES)).toEqual(before);
    expect(await filed(byEmail['email'])).toMatchObject([
      { client_id: home?.client_id, matched_by: 'email' },
    ]);
    expect(await filed(byName['email'])).toMatchObject([
      { client_id: home?.client_id, matched_by: 'name' },
    ]);
  });
});

live('two enquiries at once', () => {
  it('two new ones of one name at once make one lead with both', async () => {
    const business = `Twice At Once ${deliveryId()}`;
    const both = [enquiry({ business }), enquiry({ business })];
    const answers = await Promise.all(both.map(async (one) => await post(bodyOf(one))));
    expect(answers).toEqual([RECORDED, RECORDED]);
    const rows = await Promise.all(both.map(async (one) => await filed(one['email'])));
    expect(new Set(rows.flat().map((row) => row.client_id)).size).toBe(1);
    expect(
      rows
        .flat()
        .map((row) => row.matched_by)
        .toSorted(),
    ).toEqual(['name', 'new']);
  });
});

live('an archived client', () => {
  it('an archived client takes none: a new lead carries the day, and the next one joins it', async () => {
    const business = `Archived ${deliveryId()}`;
    const old = await createClient(business);
    await harness.world.db.admin.execute(
      `update public.clients set archived_at = now(),
              archived_by_actor_id = created_by_actor_id where id = $1::uuid`,
      [old],
    );
    const first = enquiry({ business });
    const second = enquiry({ business });
    expect(await post(bodyOf(first))).toEqual(RECORDED);
    expect(await post(bodyOf(second))).toEqual(RECORDED);
    const [one] = await filed(first['email']);
    const [two] = await filed(second['email']);
    expect(one?.client).toBe(`${business} (enquiry ${String(first['receivedAt']).slice(0, 10)})`);
    expect(one?.client_id).not.toBe(old);
    expect(two).toMatchObject({ client_id: one?.client_id, matched_by: 'name' });
  });
});

live('what is refused writes nothing', () => {
  it('a forged, altered, stale, future or unsigned message is 401, and one signal a minute', async () => {
    const raw = bodyOf(enquiry());
    const id = deliveryId();
    const other = `whsec_${Buffer.alloc(24, 7).toString('base64')}`;
    const twice = sign(raw, id);
    twice.append('webhook-id', 'enq_other');
    const before = await stored();
    intake.signals = [];
    for (const headers of [
      sign(raw, id, intake.clock, other),
      sign(`${raw} `, id),
      sign(raw, id, intake.clock - 301),
      sign(raw, id, intake.clock + 301),
      twice,
      new Headers(),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one after another, so the signals are counted
      expect((await post(raw, headers)).status).toBe(401);
    }
    expect(intake.signals).toHaveLength(1);
    intake.clock += 61;
    expect((await post(raw, new Headers())).status).toBe(401);
    expect(intake.signals).toHaveLength(2);
    expect(await stored()).toEqual(before);
  });
});

live('what is malformed or not for this form writes nothing', () => {
  it('a signed body of the wrong shape is 400 and one too large 413, never echoed', async () => {
    const before = await stored();
    const { message: _, ...bare } = enquiry();
    const wrong = [
      'not json',
      bodyOf(bare),
      bodyOf(enquiry({ extra: 'PLANTED' })),
      bodyOf(enquiry({ message: ' ' })),
      bodyOf(enquiry({ message: 'x'.repeat(5001) })),
      bodyOf(enquiry({ email: 'PLANTED' })),
      bodyOf(enquiry({ answers: [{ key: 'has_abn', question: 'Q', value: '', answer: '' }] })),
      bodyOf(enquiry(), 'enquiry.other'),
    ];
    for (const raw of wrong) {
      // oxlint-disable-next-line no-await-in-loop -- each body on its own line
      expect(await post(raw), raw.slice(0, 80)).toEqual({
        status: 400,
        text: '{"code":"HOOK_MALFORMED"}',
      });
    }
    expect((await post('x'.repeat(65 * 1024))).status).toBe(413);
    expect(await stored()).toEqual(before);
  });

  it('another business in the address or another form in the body is 403', async () => {
    const before = await stored();
    const raw = bodyOf(enquiry());
    expect((await post(raw, sign(raw, deliveryId()), 'bravo')).status).toBe(403);
    expect((await post(bodyOf(enquiry({ form: 'another-form' })))).status).toBe(403);
    expect(await stored()).toEqual(before);
  });
});

live('a fault', () => {
  it('a fault half way leaves nothing', async () => {
    const { admin } = harness.world.db;
    const data = enquiry();
    await admin.execute(
      `create function public.enquiry_fault() returns trigger language plpgsql as
         $$ begin raise exception 'made-up fault'; end $$`,
    );
    await admin.execute(
      `create trigger enquiry_fault before insert on public.enquiries
         for each row execute function public.enquiry_fault()`,
    );
    const before = await stored();
    try {
      expect(await post(bodyOf(data))).toEqual({ status: 503, text: '{"code":"HOOK_FAULT"}' });
      expect(await stored()).toEqual(before);
    } finally {
      await admin.execute('drop trigger enquiry_fault on public.enquiries');
      await admin.execute('drop function public.enquiry_fault()');
    }
    expect(await post(bodyOf(data))).toEqual(RECORDED);
  });
});
