// SPDX-License-Identifier: AGPL-3.0-only
//
// The body of a signed enquiry (#3342), `enquiry.received`: what a form outside the app may send,
// checked before a row is touched. The contract is the sending site's `docs/OPS-ASTRO-LEADS.md`.
// An unknown key, a wrong type or a text over its length is refused whole. A character Postgres
// cannot hold is replaced, never refused: a form cuts a text by half characters, and an emoji at
// the cut must not lose the enquiry.

import { z } from 'zod';
import { normaliseIdentifier } from '../../../core-records/src/identity/identifier-resolution.ts';
import type { EnquiryMessage } from '../../../core-records/src/index.ts';

const UNSTORABLE = /[\0\p{Surrogate}]/gu;
const kept = (sent: string): string => sent.replaceAll(UNSTORABLE, '\u{FFFD}').trim();
const text = (most: number) => z.string().max(most).transform(kept);
const needed = (most: number) => text(most).refine((value) => value !== '');

/** A form's own key, the one its secret is bound to. */
export const FORM_KEY: RegExp = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const ID = /^[A-Za-z0-9_-]{1,64}$/u;
const SOURCE = /^[a-z][a-z0-9-]{0,63}$/u;
const ANSWER_KEY = /^[a-z][a-z0-9_]{0,62}$/u;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

const answer = z.strictObject({
  key: z.string().regex(ANSWER_KEY),
  question: needed(200),
  value: needed(500),
  answer: needed(500),
});

const ATTRIBUTION = [
  'landingPage',
  'referrer',
  'utmSource',
  'utmMedium',
  'utmCampaign',
  'utmTerm',
  'utmContent',
  'gclid',
  'fbclid',
  'landedAt',
] as const;
const attribution = z.strictObject(
  Object.fromEntries(ATTRIBUTION.map((key) => [key, text(500)])) as Record<
    (typeof ATTRIBUTION)[number],
    ReturnType<typeof text>
  >,
);

const BODY = z.strictObject({
  type: z.literal('enquiry.received'),
  data: z.strictObject({
    form: z.string().regex(FORM_KEY),
    enquiryId: z.string().regex(ID),
    receivedAt: z.iso.datetime(),
    channel: z.literal('form'),
    name: needed(120),
    email: needed(200).refine((value) => EMAIL.test(value)),
    phone: text(40),
    business: text(160),
    interest: text(120),
    howHeard: needed(80),
    message: needed(5000),
    page: text(200),
    source: z.string().regex(SOURCE),
    attribution,
    answers: z
      .array(answer)
      .max(20)
      .refine((all) => new Set(all.map((one) => one.key)).size === all.length),
  }),
});

/** The message in a verified body, or undefined when it is not one. */
export function readEnquiry(raw: Uint8Array, deliveryId: string): EnquiryMessage | undefined {
  let sent: unknown;
  try {
    sent = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw));
  } catch {
    return undefined;
  }
  const parsed = BODY.safeParse(sent);
  if (!parsed.success) return undefined;
  const { form, receivedAt, business, channel: _, ...data } = parsed.data.data;
  return {
    ...data,
    formKey: form,
    deliveryId,
    sentAt: receivedAt,
    businessName: business,
    emailNormal: normaliseIdentifier('email', data.email),
  };
}
