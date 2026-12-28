// SPDX-License-Identifier: AGPL-3.0-only
//
// The enquiry intake's helpers (#3342), over the C32 clients world: the route mounted the way
// `composeApi` mounts it, on its own app, with a made-up secret and a clock a case can move; a
// message as the website's sender makes it; and a signer written here from the scheme, so the
// route is checked against an independent signature. Every name is made up.

import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { mountEnquiryHook } from '../../apps/api/enquiry-hook.ts';
import type { SecuritySignal } from '../../apps/api/alerts/detect.ts';
import { harness } from '../authority/c32-clients-world.ts';

export const ENQUIRY_SECRET: string = `whsec_${randomBytes(24).toString('base64')}`;
export const FORM = 'agencyastro-contact';

export const intake: { app: Hono; clock: number; signals: SecuritySignal[] } = {
  app: new Hono(),
  /** The server's clock, in seconds. */
  clock: Math.floor(Date.now() / 1000),
  signals: [],
};

/** Mount the route for `alpha`, and give the business its worker unless told not to. */
export async function mountIntake(): Promise<void> {
  const { world } = harness;
  intake.app = new Hono();
  intake.signals = [];
  mountEnquiryHook(intake.app, world.db.app, {
    secret: ENQUIRY_SECRET,
    business: 'alpha',
    form: FORM,
    resolveBusiness: async (key) =>
      await Promise.resolve(key === 'alpha' ? world.alpha : undefined),
    now: () => intake.clock * 1000,
    observe: (signal) => intake.signals.push(signal),
  });
  await world.db.admin.execute(
    `insert into public.actors (business_id, id, kind, active)
     select $1::uuid, gen_random_uuid(), 'worker', true
      where not exists (select 1 from public.actors
                         where business_id = $1::uuid and kind = 'worker' and active)`,
    [world.alpha],
  );
}

export type Sent = Record<string, unknown>;

const attribution = {
  landingPage: '/services/web-design',
  referrer: '',
  utmSource: 'google',
  utmMedium: 'cpc',
  utmCampaign: 'made-up-campaign',
  utmTerm: '',
  utmContent: '',
  gclid: 'made-up-click',
  fbclid: '',
  landedAt: '',
};

export const ANSWERS: readonly Readonly<Record<'key' | 'question' | 'value' | 'answer', string>>[] =
  [
    { key: 'has_abn', question: 'Do you have an ABN?', value: 'not-yet', answer: 'Not yet' },
    {
      key: 'annual_revenue',
      question: 'Yearly turnover',
      value: '500k-1m',
      answer: '$500k to $1m',
    },
    {
      key: 'team_size',
      question: 'How many people work in the business?',
      value: '5-19',
      answer: '5 to 19',
    },
    {
      key: 'location',
      question: 'Where are you based?',
      value: 'Madeupville',
      answer: 'Madeupville',
    },
  ];

let made = 0;
/** One message's data as the site sends it, its business and address its own unless given. */
export function enquiry(change: Sent = {}): Sent {
  made += 1;
  const own = `${String(made)}${randomBytes(3).toString('hex')}`;
  return {
    form: FORM,
    enquiryId: `enq_${own}_abc123`,
    receivedAt: new Date(intake.clock * 1000).toISOString(),
    channel: 'form',
    name: `Person ${own}`,
    email: `person-${own}@example.invalid`,
    phone: '07 0000 0000',
    business: `Made Up Co ${own}`,
    interest: 'Web design',
    howHeard: 'Google ad',
    message: `Hello from ${own}.`,
    page: '/contact',
    source: 'google-ads',
    attribution,
    answers: ANSWERS,
    ...change,
  };
}

export const bodyOf = (data: Sent, type = 'enquiry.received'): string =>
  JSON.stringify({ type, data });
export const deliveryId = (): string => `enq_${randomUUID().replaceAll('-', '').slice(0, 24)}`;

export function sign(
  raw: Uint8Array | string,
  id: string,
  at: number = intake.clock,
  secret: string = ENQUIRY_SECRET,
): Headers {
  const mac = createHmac('sha256', Buffer.from(secret.slice('whsec_'.length), 'base64'))
    .update(`${id}.${String(at)}.`)
    .update(raw)
    .digest('base64');
  return new Headers({
    'content-type': 'application/json',
    'webhook-id': id,
    'webhook-timestamp': String(at),
    'webhook-signature': `v1,${mac}`,
  });
}

export interface Answered {
  readonly status: number;
  readonly text: string;
}

export async function post(
  raw: string,
  headers: Headers = sign(raw, deliveryId()),
  business = 'alpha',
): Promise<Answered> {
  const answer = await intake.app.request(`/api/hooks/enquiries/${business}`, {
    method: 'POST',
    headers,
    body: raw,
  });
  return { status: answer.status, text: await answer.text() };
}

export const RECORDED: Answered = { status: 200, text: '{"code":"RECORDED"}' };
export const ALREADY: Answered = { status: 200, text: '{"code":"ALREADY_RECORDED"}' };

export interface FiledRow {
  readonly client_id: string;
  readonly client: string;
  readonly matched_by: string;
  readonly message: string;
  readonly phone: string;
}

/** The rows an address or a message left, the oldest first. */
export async function filed(email: unknown): Promise<readonly FiledRow[]> {
  return await harness.world.db.admin.execute<FiledRow>(
    `select e.client_id, c.name as client, e.matched_by, e.message, e.phone
       from public.enquiries e join public.clients c on c.id = e.client_id
      where e.email = $1 order by e.received_at, e.id`,
    [email],
  );
}

const TOUCHED = [
  'enquiries',
  'clients',
  'records',
  'record_links',
  'people',
  'person_identifiers',
  'record_field_changes',
  'audit_events',
] as const;

/** Every row an enquiry could write, one digest a table: a refusal leaves each as it was. */
export async function stored(
  tables: readonly string[] = TOUCHED,
): Promise<readonly (string | undefined)[]> {
  return await Promise.all(
    tables.map(async (table) => {
      const [row] = await harness.world.db.admin.execute<{ digest: string }>(
        `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest
           from public.${table} t`,
      );
      return row?.digest;
    }),
  );
}
