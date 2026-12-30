// SPDX-License-Identifier: AGPL-3.0-only
//
// The enquiry intake's limits, its reader and its gate (#3342): a delivery recorded already is
// answered before any limit; the hour's count holds with two at once; ABN status and turnover go
// to a holder of `billing:manage` alone; another business sees nothing; and with the first-client
// gate shut, or no worker, nothing is written. Its own world, because it fills the hour and sets
// the installation's mode.

import { beforeAll, describe, expect, it } from 'vitest';
import { ENQUIRY_LIMITS, GATE_ITEMS } from '../../packages/core-commands/src/index.ts';
import { classOf } from '../../packages/core-wire/src/index.ts';
import { ENQUIRY_EFFECTS } from '../../packages/core-commands/src/commands/enquiry-land.ts';
import { gateRecordBody } from '../acceptance/role-case-gate-bodies.ts';
import { serverUrl } from '../acceptance/world.ts';
import {
  as,
  clientToken,
  give,
  harness,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { grantTo, WHOLE_BUSINESS, type Member } from '../commands/fixture.ts';
import {
  ALREADY,
  bodyOf,
  deliveryId,
  enquiry,
  filed,
  mountIntake,
  post,
  postAtOnce,
  RECORDED,
  sign,
  stored,
} from './enquiry-intake-world.ts';

const live = describe.skipIf(serverUrl === undefined);
useClientsWorld();
beforeAll(async () => {
  if (serverUrl !== undefined) await mountIntake();
});

const LIMITED = { status: 429, text: '{"code":"RATE_LIMITED"}' };
const SHUT = { status: 503, text: '{"code":"INTAKE_SHUT"}' };

/** Fill the hour to `left` short of the business's limit, by copies of one recorded enquiry. */
async function fillHour(email: unknown, left: number): Promise<void> {
  await harness.world.db.admin.execute(
    `insert into public.enquiries
       (business_id, client_id, matched_by, form_key, delivery_id, enquiry_id, sent_at, name,
        email, email_normal, how_heard, message, source)
     select e.business_id, e.client_id, 'email', e.form_key, 'fill_' || n, 'fill_' || n, e.sent_at,
            e.name, 'fill-' || n || '@example.invalid', 'fill-' || n || '@example.invalid',
            e.how_heard, e.message, e.source
       from (select * from public.enquiries where email = $1 limit 1) e,
            generate_series(1, $2::int - (select count(*)::int from public.enquiries
              where business_id = $3 and received_at > now() - interval '1 hour')) n`,
    [email, ENQUIRY_LIMITS.business - left, harness.world.alpha],
  );
}

live('who reads an enquiry', () => {
  it('billing managers see every answer; a teammate learns which question was answered; an outside party and another business nothing', async () => {
    const data = enquiry({ message: '<script>PLANTED</script>' });
    expect(await post(bodyOf(data))).toEqual(RECORDED);
    const [row] = await filed(data['email']);
    const clientId = String(row?.client_id);
    const { world } = harness;
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await grantTo(tx, world.ada as unknown as Member, 'manage', WHOLE_BUSINESS, false, 'billing');
    });
    const own = await as('/enquiry/list', { clientId });
    expect(outcome(own)).toEqual({ status: 200, code: 'ok' });
    expect(own.body['enquiries']).toMatchObject([
      {
        matchedBy: 'new',
        message: '<script>PLANTED</script>',
        source: 'google-ads',
        attribution: { gclid: 'made-up-click', utmCampaign: 'made-up-campaign' },
        withheld: [],
      },
    ]);
    expect(JSON.stringify(own.body)).toContain('$500k to $1m');

    const { personId } = tia;
    const given = await give({ holderId: personId, collection: 'task', action: 'read', clientId });
    expect(outcome(given)).toEqual({ status: 200, code: 'ok' });
    const mate = await as('/enquiry/list', { clientId }, tiaToken);
    expect(outcome(mate)).toEqual({ status: 200, code: 'ok' });
    expect(mate.body['enquiries']).toMatchObject([
      { withheld: ['Do you have an ABN?', 'Yearly turnover'], answers: [{}, {}] },
    ]);
    const text = JSON.stringify(mate.body);
    for (const hidden of ['Not yet', 'not-yet', '$500k', '500k-1m', 'has_abn', 'annual_revenue']) {
      expect(text, hidden).not.toContain(hidden);
    }
    expect((await as('/enquiry/list', { clientId }, clientToken)).status).toBe(404);
    const elsewhere = await as('/enquiry/list', { clientId }, world.bea.token, 'bravo');
    expect(elsewhere.status).toBe(404);
    const seen = await world.db.app.withBusiness(
      world.bravo,
      async (tx) => await tx.query('select id from public.enquiries'),
    );
    expect(seen).toEqual([]);
  });
});

live('the limits', () => {
  it('one address: the sixth in an hour is 429 and writes nothing', async () => {
    const { email, business } = enquiry();
    for (let n = 0; n < ENQUIRY_LIMITS.email; n += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one after another, up to the limit
      expect(await post(bodyOf(enquiry({ email, business })))).toEqual(RECORDED);
    }
    const before = await stored();
    expect(await post(bodyOf(enquiry({ email, business })))).toEqual(LIMITED);
    expect(await stored()).toEqual(before);
  });

  it('the business: with one place left two at once make one, and a repeat is still 200', async () => {
    const data = enquiry();
    const raw = bodyOf(data);
    const id = deliveryId();
    expect(await post(raw, sign(raw, id))).toEqual(RECORDED);
    await fillHour(data['email'], 1);
    const both = await postAtOnce([[bodyOf(enquiry())], [bodyOf(enquiry())]]);
    expect(both.map((one) => one.status).toSorted()).toEqual([200, 429]);
    const before = await stored();
    expect(await post(raw, sign(raw, id))).toEqual(ALREADY);
    expect(await post(bodyOf(enquiry()))).toEqual(LIMITED);
    expect(await stored()).toEqual(before);
    await harness.world.db.admin.execute(
      "update public.enquiries set received_at = received_at - interval '2 hours'",
    );
    expect(await post(bodyOf(enquiry()))).toEqual(RECORDED);
  });
});

live('when the intake is shut', () => {
  it('an enquiry is client data; no worker, or a gate item open on real data, writes nothing', async () => {
    expect(classOf(ENQUIRY_EFFECTS)).toBe('client-data');
    const { admin } = harness.world.db;
    const raw = bodyOf(enquiry());
    await admin.execute(
      "update public.actors set active = false, deactivated_at = now() where kind = 'worker'",
    );
    const before = await stored();
    expect(await post(raw)).toEqual(SHUT);
    expect(await stored()).toEqual(before);
    await admin.execute(
      "update public.actors set active = true, deactivated_at = null where kind = 'worker'",
    );

    const items = GATE_ITEMS.map((item) => gateRecordBody(item));
    await admin.execute('update ops.installation set operator_business_id = $1', [
      harness.world.alpha,
    ]);
    await admin.execute(
      `insert into ops.gate_items (item, evidence, statement)
       select * from unnest($1::text[], $2::text[], $3::text[]) on conflict (item) do nothing`,
      [
        items.map((one) => one['item']),
        items.map((one) => one['evidence']),
        items.map((one) => one['statement'] ?? null),
      ],
    );
    await admin.execute("update ops.installation set mode = 'real'");
    expect(await post(raw)).toEqual(RECORDED);
    await admin.execute("delete from ops.gate_items where item = 'phone-alerts'");
    const shut = await stored();
    expect(await post(bodyOf(enquiry()))).toEqual(SHUT);
    expect(await stored()).toEqual(shut);
  });
});
