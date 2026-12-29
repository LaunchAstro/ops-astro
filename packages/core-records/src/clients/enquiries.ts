// SPDX-License-Identifier: AGPL-3.0-only
//
// Enquiries from a form outside the app (#3342, #3343): where one is filed, its row, and the rows
// a client's card reads. Nothing here changes a client that exists already: an email, a phone or a
// business name typed by a stranger is no proof of who they are, so a match files the message
// there and adds no contact and changes no field.

import type { TenantQuery } from '../tenancy/database.ts';
import { normaliseIdentifier } from '../identity/identifier-resolution.ts';
import { CONTACT_LINK } from '../people/contacts.ts';

export type EnquiryMatch = 'new' | 'email' | 'phone' | 'name';

export interface FormAnswer {
  readonly key: string;
  readonly question: string;
  readonly value: string;
  readonly answer: string;
}

/** One message as it was typed, checked for length and shape alone. */
export interface EnquiryMessage {
  readonly formKey: string;
  readonly deliveryId: string;
  readonly enquiryId: string;
  readonly sentAt: string;
  readonly name: string;
  readonly email: string;
  readonly emailNormal: string;
  readonly phone: string;
  readonly businessName: string;
  readonly interest: string;
  readonly howHeard: string;
  readonly message: string;
  readonly page: string;
  readonly source: string;
  readonly attribution: Readonly<Record<string, string>>;
  readonly answers: readonly FormAnswer[];
}

/** The client an earlier delivery of this id was filed at, or undefined. */
export async function enquiryRecorded(
  tx: TenantQuery,
  deliveryId: string,
): Promise<string | undefined> {
  const [row] = await tx.query<{ readonly client_id: string }>(
    'select client_id from public.enquiries where business_id = $1 and delivery_id = $2',
    [tx.businessId, deliveryId],
  );
  return row?.client_id;
}

/** How many messages this business, or one address in it, sent in the last hour. */
export async function enquiriesInHour(tx: TenantQuery, emailNormal?: string): Promise<number> {
  const [row] = await tx.query<{ readonly n: number }>(
    `select count(*)::int as n from public.enquiries
      where business_id = $1 and ($2::text is null or email_normal = $2)
        and received_at > clock_timestamp() - interval '1 hour'`,
    [tx.businessId, emailNormal ?? null],
  );
  return row?.n ?? 0;
}

/**
 * The newest live client an address is known at: a current address of one of its contacts, or an
 * earlier enquiry filed there. A retired or rejected address matches nothing.
 */
export async function clientByEmail(
  tx: TenantQuery,
  emailNormal: string,
): Promise<string | undefined> {
  const [row] = await tx.query<{ readonly id: string }>(
    `select c.id from public.clients c
      where c.business_id = $1 and c.archived_at is null
        and (exists (select 1 from public.enquiries e
                      where e.business_id = c.business_id and e.client_id = c.id
                        and e.email_normal = $2)
          or exists (select 1 from public.live_record_links l
                       join public.person_identifiers i
                         on i.business_id = l.business_id and i.person_id = l.to_record_id
                      where l.business_id = c.business_id and l.from_record_id = c.id
                        and l.link_type = $3 and i.kind = 'email' and i.value = $2
                        and i.retired_at is null and i.review_state <> 'rejected'))
      order by c.created_at desc, c.id limit 1`,
    [tx.businessId, emailNormal, CONTACT_LINK],
  );
  return row?.id;
}

/** Digits a number needs before it can say whose it is; the last ones are the subscriber's own. */
const PHONE_DIGITS = 8;

/**
 * The forms one Australian number is kept in, whichever was typed: `07 1234 5609`,
 * `+61 7 1234 5609` or `61712345609`. Another country's is its own form alone. A number too short,
 * or whose own last digits are one or two over and over (`07 0000 0000`) or counted up
 * (`07 1234 5678`), is what people type to pass a form, and has no form at all. A country's or an
 * area's digits before them say nothing, so `+61 7 0000 0000` is no better.
 */
export function phoneForms(typed: string): readonly string[] {
  const normal = normaliseIdentifier('phone', typed);
  const digits = normal.replace('+', '');
  const own = digits.slice(-PHONE_DIGITS);
  if (own.length < PHONE_DIGITS || new Set(own).size <= 2) return [];
  if ('01234567890'.includes(own)) return [];
  const local = /^(?:\+?61|0)([2-478]\d{8})$/u.exec(normal)?.[1];
  return local === undefined ? [normal] : [`0${local}`, `+61${local}`, `61${local}`];
}

/**
 * The one live client a phone is known at, by a current number of one of its contacts. Two
 * clients with one number, an office's or an agent's, are no answer, so it is undefined then. A
 * retired or rejected number matches nothing.
 */
export async function clientByPhone(tx: TenantQuery, typed: string): Promise<string | undefined> {
  const forms = phoneForms(typed);
  if (forms.length === 0) return undefined;
  const rows = await tx.query<{ readonly id: string }>(
    `select distinct c.id from public.person_identifiers i
       join public.live_record_links l
         on l.business_id = i.business_id and l.to_record_id = i.person_id and l.link_type = $3
       join public.clients c on c.business_id = l.business_id and c.id = l.from_record_id
      where i.business_id = $1 and i.kind = 'phone' and i.value = any($2::text[])
        and i.retired_at is null and i.review_state <> 'rejected' and c.archived_at is null
      limit 2`,
    [tx.businessId, forms, CONTACT_LINK],
  );
  return rows.length === 1 ? rows[0]?.id : undefined;
}

/** The live client holding this name in any letter case; undefined when it is archived or nobody's. */
export async function liveClientNamed(tx: TenantQuery, name: string): Promise<string | undefined> {
  const [row] = await tx.query<{ readonly id: string }>(
    `select id from public.clients
      where business_id = $1 and lower(name) = lower($2) and archived_at is null`,
    [tx.businessId, name],
  );
  return row?.id;
}

export async function insertEnquiry(
  tx: TenantQuery,
  clientId: string,
  matchedBy: EnquiryMatch,
  sent: EnquiryMessage,
): Promise<void> {
  await tx.query(
    `insert into public.enquiries
       (business_id, client_id, matched_by, form_key, delivery_id, enquiry_id, sent_at, name, email,
        email_normal, phone, business_name, interest, how_heard, message, page, source,
        attribution, answers)
     values ($1, $2::uuid, $3, $4, $5, $6, $7::timestamptz, $8, $9, $10, $11, $12, $13, $14, $15,
             $16, $17, $18::text::jsonb, $19::text::jsonb)`,
    [
      tx.businessId,
      clientId,
      matchedBy,
      sent.formKey,
      sent.deliveryId,
      sent.enquiryId,
      sent.sentAt,
      sent.name,
      sent.email,
      sent.emailNormal,
      sent.phone,
      sent.businessName,
      sent.interest,
      sent.howHeard,
      sent.message,
      sent.page,
      sent.source,
      JSON.stringify(sent.attribution),
      JSON.stringify(sent.answers),
    ],
  );
}

/** One enquiry on a client's card. `withheld` names the questions whose answers this reader may not see. */
export interface EnquiryRow {
  readonly id: string;
  readonly receivedAt: string;
  readonly matchedBy: EnquiryMatch;
  readonly name: string;
  readonly email: string;
  readonly phone: string;
  readonly businessName: string;
  readonly interest: string;
  readonly howHeard: string;
  readonly message: string;
  readonly page: string;
  readonly source: string;
  readonly attribution: Readonly<Record<string, string>>;
  readonly answers: readonly { readonly question: string; readonly answer: string }[];
  readonly withheld: readonly string[];
}

/** Answers about a business's standing and money, shown to a holder of `billing:manage` alone. */
export const GUARDED_ANSWERS: ReadonlySet<string> = new Set(['has_abn', 'annual_revenue']);

/** The most a card shows; the rest stay in the table. */
export const ENQUIRIES_SHOWN = 50;

/** A client's enquiries, the newest first. */
export async function listEnquiries(
  tx: TenantQuery,
  clientId: string,
  guarded: boolean,
): Promise<readonly EnquiryRow[]> {
  const rows = await tx.query<
    Omit<EnquiryRow, 'answers' | 'withheld'> & { readonly answers: readonly FormAnswer[] }
  >(
    `select id, to_jsonb(received_at) #>> '{}' as "receivedAt", matched_by as "matchedBy", name,
            email, phone, business_name as "businessName", interest, how_heard as "howHeard",
            message, page, source, attribution, answers
       from public.enquiries where business_id = $1 and client_id = $2::uuid
      order by received_at desc, id limit $3`,
    [tx.businessId, clientId, ENQUIRIES_SHOWN],
  );
  // Each row is this read's own, so its answers are replaced on it, never beside it.
  return rows.map((row) => {
    const hidden = guarded ? [] : row.answers.filter((one) => GUARDED_ANSWERS.has(one.key));
    const answers = row.answers
      .filter((one) => !hidden.includes(one))
      .map(({ question, answer }) => ({ question, answer }));
    return Object.assign(row, { answers, withheld: hidden.map((one) => one.question) });
  });
}
