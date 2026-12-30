// SPDX-License-Identifier: AGPL-3.0-only
//
// A verified enquiry put on a lead (#3342, #3343), in one transaction of its business: all of it
// or nothing. System work, with no person signed in, so the business's own worker actor is the
// author and a business without one records nothing.
//
// One lock for the business holds from the first look to commit. Under it a delivery recorded
// already answers so before any limit is asked, the hour's count is read, and two new enquiries
// of one name cannot both find nobody. A lead made by hand meanwhile takes no such lock: the
// name's unique index settles that race, and the enquiry is then filed at the lead that won.
//
// A client that exists already is not touched: the message is filed there and nothing else
// (`enquiries.ts`). Whatever is refused here, the sending site still mails the enquiry.

import { createHash } from 'node:crypto';
import {
  addContact,
  advisoryLock,
  BY_FORM,
  checkLines,
  clientByEmail,
  clientByPhone,
  createClient,
  enquiriesInHour,
  enquiryRecorded,
  insertEnquiry,
  liveClientNamed,
  updateClientRecord,
  type BusinessId,
  type Database,
  type EnquiryMatch,
  type EnquiryMessage,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import type { DataEffects } from '../../../core-wire/src/index.ts';
import { writeAuditEvent } from './audit.ts';
import { effectsGate } from './first-client-gate.ts';

export type EnquiryOutcome = 'RECORDED' | 'ALREADY_RECORDED' | 'RATE_LIMITED' | 'INTAKE_SHUT';

/** Messages an hour: from every address in the business, and from one. */
export const ENQUIRY_LIMITS = { business: 60, email: 5 } as const;

/** What an enquiry writes, for the first-client gate: real people's details, from outside. */
export const ENQUIRY_EFFECTS: DataEffects = {
  writes: [
    'enquiries',
    'clients',
    'records',
    'record_field_changes',
    'people',
    'person_identifiers',
    'record_links',
  ].map((kind) => ({ kind, scope: 'client' as const })),
  intake: ['public-form'],
  outside: [],
  access: false,
};

const SOURCES: Readonly<Record<string, string>> = {
  'google-ads': 'Google Ads',
  'meta-ads': 'Meta Ads',
  campaign: 'Campaign',
  'organic-search': 'Google search',
  referral: 'Referral',
  direct: 'Direct',
};

const digestOf = (text: string): string => createHash('sha256').update(text).digest('hex');

const COMMAND = 'enquiry.record';

/** Over within this, so a sender that waits five seconds hears an answer. */
const LAND_MS = 3000;

export async function landEnquiry(
  database: Database,
  business: BusinessId,
  sent: EnquiryMessage,
): Promise<EnquiryOutcome> {
  return await database.withBusiness(business, async (tx) => await land(tx, sent), {
    deadline: Date.now() + LAND_MS,
  });
}

async function land(tx: TenantQuery, sent: EnquiryMessage): Promise<EnquiryOutcome> {
  if ((await effectsGate(tx, ENQUIRY_EFFECTS)) !== undefined) return 'INTAKE_SHUT';
  const [worker] = await tx.query<{ readonly id: string }>(
    `select id from public.actors where business_id = $1 and kind = 'worker' and active
      order by id limit 1 for share`,
    [tx.businessId],
  );
  if (worker === undefined) return 'INTAKE_SHUT';
  await advisoryLock(tx, `enquiry:${tx.businessId}`);
  if ((await enquiryRecorded(tx, sent.deliveryId)) !== undefined) return 'ALREADY_RECORDED';
  if ((await enquiriesInHour(tx)) >= ENQUIRY_LIMITS.business) return 'RATE_LIMITED';
  if ((await enquiriesInHour(tx, sent.emailNormal)) >= ENQUIRY_LIMITS.email) return 'RATE_LIMITED';

  const { clientId, by } = await fileAt(tx, worker.id, sent);
  await insertEnquiry(tx, clientId, by, sent);
  await writeAuditEvent(tx, {
    actorId: worker.id,
    command: COMMAND,
    operationId: sent.deliveryId,
    outcome: 'applied',
    subjectRecordId: clientId,
    payloadDigest: digestOf(sent.deliveryId),
  });
  return 'RECORDED';
}

interface Filed {
  readonly clientId: string;
  readonly by: EnquiryMatch;
}

/** The client the message belongs at, made as a lead when there is none. */
async function fileAt(tx: TenantQuery, actorId: string, sent: EnquiryMessage): Promise<Filed> {
  const name = sent.businessName === '' ? sent.name : sent.businessName;
  // An archived client keeps its name, so the new lead's carries the day, and the delivery's own
  // mark where the day's is taken too. The form's lengths leave room for both.
  const day = sent.sentAt.slice(0, 10);
  const mark = digestOf(sent.deliveryId).slice(0, 8);
  const known = await clientByEmail(tx, sent.emailNormal);
  if (known !== undefined) return { clientId: known, by: 'email' };
  const called = await clientByPhone(tx, sent.phone);
  if (called !== undefined) return { clientId: called, by: 'phone' };
  for (const tried of [name, `${name} (enquiry ${day})`, `${name} (enquiry ${day}, ${mark})`]) {
    // oxlint-disable-next-line no-await-in-loop -- one name after another, until one is settled
    const filed = await fileUnder(tx, tried, actorId, sent);
    if (filed !== undefined) return filed;
  }
  throw new Error('enquiry: no free name for a new lead');
}

/** The live client of this name, or a new lead under it; undefined when an archived one holds it. */
async function fileUnder(
  tx: TenantQuery,
  name: string,
  actorId: string,
  sent: EnquiryMessage,
): Promise<Filed | undefined> {
  const made = await createClient(tx, name, actorId);
  if (made.ok) {
    await fillLead(tx, made.value, actorId, sent);
    return { clientId: made.value, by: 'new' };
  }
  const held = await liveClientNamed(tx, name);
  return held === undefined ? undefined : { clientId: held, by: 'name' };
}

/** The new lead's stage, source and contact. A phone the card refuses stays on the enquiry alone. */
async function fillLead(
  tx: TenantQuery,
  clientId: string,
  actorId: string,
  sent: EnquiryMessage,
): Promise<void> {
  const changed = await updateClientRecord(tx, {
    recordId: clientId,
    expectedRevision: 1,
    fields: { lifecycle: 'Lead', source: SOURCES[sent.source] ?? sent.source },
    actorId,
    operationId: sent.deliveryId,
    byAgent: false,
  });
  if (!changed.ok) throw new Error(`enquiry: the lead was refused (${changed.refusal.code})`);
  const card = { name: sent.name, email: sent.email };
  const full = checkLines({ ...card, phone: sent.phone }, true);
  const lines = full.ok ? full : checkLines(card, true);
  if (!lines.ok) throw new Error(`enquiry: the contact was refused (${lines.refusal.code})`);
  const added = await addContact(tx, {
    clientId,
    actorId,
    byAgent: false,
    lines: lines.lines,
    main: true,
    source: BY_FORM,
  });
  if (!added.ok) throw new Error(`enquiry: the contact was refused (${added.refusal.code})`);
}
