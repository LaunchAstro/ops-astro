// SPDX-License-Identifier: AGPL-3.0-only
//
// A contact's card changed as one version (CS-7.12): every changed line lands
// with the person record's next revision, or nothing does. The revision is
// compared after the client's and the contact's locks are held, so two saves
// from one revision cannot both land. Each changed line comes back with its
// old and new value for the tracked action and the audit.
//
// Email and phone change by observation (CS-7.10, RC-2): the old address is
// retired and kept, the new one observed, never an overwrite. Clearing one
// retires it. The name changes on the `people` row; the role on the link.
// A save that carries an email or a phone takes the business's identifier lock
// before any row, so it never deadlocks with a batch resolving the same person
// (`identity/identifier-locks.ts`).

import type { TenantQuery } from '../tenancy/database.ts';
import { refuseCommand } from '../register.ts';
import { lockIdentifiersForSave } from '../identity/identifier-locks.ts';
import { writeRecordData } from '../records/data-write.ts';
import {
  IDENTIFIER_LINES,
  PERSON_DATA_LINES,
  type CheckedLines,
  type ContactLine,
} from './contact-values.ts';
import { lockContact, type LockedContact } from './contact-locks.ts';
import {
  CARD_SOURCES,
  lockClient,
  noContact,
  observe,
  retire,
  type ContactCall,
  type Refused,
} from './contacts.ts';

export interface ContactChange extends ContactCall {
  readonly personId: string;
  readonly expectedRevision: unknown;
  readonly lines: CheckedLines;
  /** The command's, kept on each changed line's old and new value. */
  readonly operationId: string;
}

export interface LineChange {
  readonly key: ContactLine;
  readonly from: string | null;
  readonly to: string | null;
}

export type ContactChanged =
  | Refused
  | { readonly ok: true; readonly revision: number; readonly changed: readonly LineChange[] };

/** The live hand-entered address of a kind, newest first: what the card shows. */
async function currentAddress(
  tx: TenantQuery,
  personId: string,
  kind: string,
): Promise<string | null> {
  const [row] = await tx.query<{ readonly observed_value: string }>(
    `select observed_value from public.person_identifiers
      where business_id = $1 and person_id = $2::uuid and kind = $3 and source_system = any($4::text[])
        and retired_at is null
      order by last_observed_at desc, id limit 1`,
    [tx.businessId, personId, kind, CARD_SOURCES],
  );
  return row?.observed_value ?? null;
}

async function before(
  tx: TenantQuery,
  personId: string,
  contact: LockedContact,
  key: ContactLine,
): Promise<string | null> {
  const kind = IDENTIFIER_LINES[key];
  if (kind !== undefined) return await currentAddress(tx, personId, kind);
  if (key === 'name') return contact.name;
  if (key === 'role') return contact.role;
  const value = contact.data[key];
  return typeof value === 'string' ? value : null;
}

/** The lines whose value differs from what the card holds now. */
async function changesOf(
  tx: TenantQuery,
  change: ContactChange,
  contact: LockedContact,
): Promise<readonly LineChange[]> {
  const changes: LineChange[] = [];
  for (const [key, checked] of change.lines) {
    // oxlint-disable-next-line no-await-in-loop -- seven lines at most, one transaction
    const from = await before(tx, change.personId, contact, key);
    if (from !== checked.value) changes.push({ key, from, to: checked.value });
  }
  return changes;
}

async function writeIdentity(
  tx: TenantQuery,
  change: ContactChange,
  contact: LockedContact,
  changes: readonly LineChange[],
): Promise<void> {
  for (const { key } of changes) {
    const kind = IDENTIFIER_LINES[key];
    const checked = change.lines.get(key);
    if (kind === undefined || checked === undefined) continue;
    // oxlint-disable-next-line no-await-in-loop -- email and phone, one transaction
    await retire(tx, change.personId, kind, checked.normal, change.actorId);
    // oxlint-disable-next-line no-await-in-loop -- email and phone, one transaction
    await observe(tx, change.personId, key, checked);
  }
  const named = changes.find((each) => each.key === 'name');
  if (named !== undefined) {
    await tx.query(
      `update public.people set display_name = $3 where business_id = $1 and id = $2::uuid`,
      [tx.businessId, change.personId, named.to],
    );
  }
  if (changes.some((each) => each.key === 'role')) {
    await tx.query('select public.contact_link_set_role($1::uuid, $2)', [
      contact.linkId,
      change.lines.get('role')?.value ?? null,
    ]);
  }
}

/** The person record's data with the changed card lines set or cleared; always a new revision. */
async function writeCard(
  tx: TenantQuery,
  change: ContactChange,
  changes: readonly LineChange[],
): Promise<number | undefined> {
  const set: Record<string, string> = {};
  const clear: string[] = [];
  for (const { key, to } of changes) {
    if (!PERSON_DATA_LINES.includes(key)) continue;
    if (to === null) clear.push(key);
    else set[key] = to;
  }
  const written = await writeRecordData(
    tx,
    change.personId,
    'data = (data || $3::jsonb) - $4::text[]',
    [set, clear],
  );
  return written?.revision;
}

/** Each changed line's old and new value at the person record's new revision. */
async function keepChanges(
  tx: TenantQuery,
  change: ContactChange,
  changes: readonly LineChange[],
  revision: number,
): Promise<void> {
  await tx.query(
    `insert into public.record_field_changes
       (business_id, record_id, field_key, old_value, new_value, revision, actor_id, operation_id)
     select $1, $2::uuid, c.key, to_jsonb(c.old), to_jsonb(c.new), $6, $7, $8
       from unnest($3::text[], $4::text[], $5::text[]) as c(key, old, new)`,
    [
      tx.businessId,
      change.personId,
      changes.map((each) => each.key),
      changes.map((each) => each.from),
      changes.map((each) => each.to),
      revision,
      change.actorId,
      change.operationId,
    ],
  );
}

/** Change a contact's card as one version, or nothing; refused on a stale revision. */
export async function updateContact(
  tx: TenantQuery,
  change: ContactChange,
): Promise<ContactChanged> {
  const addressed = [...change.lines.keys()].some((line) => IDENTIFIER_LINES[line] !== undefined);
  if (addressed) await lockIdentifiersForSave(tx);
  const locked = await lockClient(tx, change);
  if (locked !== undefined) return locked;
  const contact = await lockContact(tx, change.clientId, change.personId);
  if (contact === undefined) return noContact();
  if (change.expectedRevision !== contact.revision) {
    return {
      ok: false,
      refusal: refuseCommand(
        'VERSION_STALE',
        [`revision=${String(contact.revision)}`],
        ['Someone saved this contact since you opened it. Read it again, then make your change.'],
      ),
    };
  }
  const changes = await changesOf(tx, change, contact);
  if (changes.length === 0) return { ok: true, revision: contact.revision, changed: [] };
  await writeIdentity(tx, change, contact, changes);
  const revision = await writeCard(tx, change, changes);
  if (revision === undefined) return noContact();
  await keepChanges(tx, change, changes, revision);
  return { ok: true, revision, changed: changes };
}
