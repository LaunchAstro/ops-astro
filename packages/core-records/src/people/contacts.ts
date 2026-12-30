// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's contacts (#2644; CS-7.10, CS-7.11, CR-24, R-CRM-4). A contact is
// a person linked to the client's record by a `contact` link carrying the
// role, the period and the main mark. Every write here takes the client's row
// lock first and reads its archive and "no agent edits" switches in that same
// locked statement, so a switch turned on while a write waited is the one the
// write obeys, and two writes to one client's contacts never interleave: two
// "make main" at once land one after the other and leave one main.
//
// A contact is never a login. Adding one writes a `people` row, a person
// record sharing its id, its identifiers and the link, and no actor,
// membership, login or grant. Email and phone are observed identifiers with
// source `entered_by_hand`, or a form's, left `observed`: sign-in and a team
// invitation read only `confirmed` ones. A client's login is offered to the
// address on the card, when a person of the team chooses that contact. A
// changed address retires the old row and keeps it, so past mail from it still
// matches the person. An address already on another person is a second
// observation of it on this person, never a merge.
//
// A person is reached only through this client: every call names the client,
// and a person who holds no contact link from it (or who is on the team) is
// NOT_FOUND, the same answer as an id that does not exist.

import { randomUUID } from 'node:crypto';
import type { TenantQuery } from '../tenancy/database.ts';
import { refuseCommand, type CommandRefusal } from '../register.ts';
import { PERSON_TYPE_KEY } from './person-type.ts';
import {
  IDENTIFIER_LINES,
  PERSON_DATA_LINES,
  type CheckedLine,
  type CheckedLines,
  type ContactLine,
} from './contact-values.ts';
import { lockContact, type LockedContact } from './contact-locks.ts';

export const CONTACT_LINK = 'contact';
export const BY_HAND = 'entered_by_hand';
/** An address its owner, or someone saying so, typed into a form outside the app (#3342). */
export const BY_FORM = 'website_enquiry';
/** The sources a contact's card shows and changes: a change by hand retires either. */
export const CARD_SOURCES: readonly string[] = [BY_HAND, BY_FORM];

/** Who writes, about which client; `byAgent` for an agent under its delegation. */
export interface ContactCall {
  readonly clientId: string;
  readonly actorId: string;
  readonly byAgent: boolean;
}

export type Refused = { readonly ok: false; readonly refusal: CommandRefusal };

const refusing = (refusal: CommandRefusal): Refused => ({ ok: false, refusal });

/** A person this client does not reach: one answer for absent, foreign, ended and team. */
export const noContact = (): Refused =>
  refusing(
    refuseCommand(
      'CONTACT_NOT_OF_THIS_CLIENT',
      ['personId'],
      ['This client has no contact with that id. Name the client the person is a contact of.'],
    ),
  );

/**
 * The client row, locked, with its switches read in the same statement; or the
 * refusal. A client with no client record is not a client this slice serves.
 */
export async function lockClient(tx: TenantQuery, call: ContactCall): Promise<Refused | undefined> {
  const [anchor] = await tx.query<{ readonly archived: boolean; readonly no_agent_edits: boolean }>(
    `select c.archived_at is not null as archived, c.no_agent_edits
       from public.clients c
       join public.records r on r.business_id = c.business_id and r.id = c.id and r.deleted_at is null
       join public.record_types t
         on t.business_id = r.business_id and t.id = r.record_type_id and t.key = 'client'
      where c.business_id = $1 and c.id = $2::uuid
      for update of c`,
    [tx.businessId, call.clientId],
  );
  if (anchor === undefined) {
    return refusing(
      refuseCommand('NOT_FOUND', ['clientId'], ['No client of this business has that id.']),
    );
  }
  if (anchor.archived) {
    return refusing(
      refuseCommand(
        'CLIENT_ARCHIVED',
        ['clientId'],
        [
          'This client is archived, so its contacts, services and tags read and do not change.',
          'Send client.unarchive to bring it back first.',
        ],
      ),
    );
  }
  if (call.byAgent && anchor.no_agent_edits) {
    return refusing(
      refuseCommand(
        'CLIENT_NO_AGENT_EDITS',
        ['clientId'],
        ['This client has no agent edits on: a person changes its contacts, services and tags.'],
      ),
    );
  }
  return undefined;
}

const dataOf = (lines: CheckedLines): Record<string, string> =>
  Object.fromEntries(
    PERSON_DATA_LINES.flatMap((key) => {
      const value = lines.get(key)?.value ?? null;
      return value === null ? [] : [[key, value]];
    }),
  );

/**
 * One observation of an address typed on the card. The same address already
 * on this person, from any source, is the one row the schema keeps for it:
 * it is seen again by hand, so it takes this source and comes out of
 * retirement, the last observation's source winning as in
 * `identifier-resolution.ts`. Its review state is never touched here.
 */
async function observe(
  tx: TenantQuery,
  personId: string,
  line: ContactLine,
  checked: CheckedLine,
  source: string = BY_HAND,
): Promise<void> {
  const kind = IDENTIFIER_LINES[line];
  if (kind === undefined || checked.value === null || checked.normal === null) return;
  await tx.query(
    `insert into public.person_identifiers
       (business_id, id, person_id, kind, value, observed_value, source_system)
     values ($1, gen_random_uuid(), $2::uuid, $3, $4, $5, $6)
     on conflict (business_id, person_id, kind, value) do update
       set observed_value = excluded.observed_value, last_observed_at = now(),
           source_system = excluded.source_system, source_id = null,
           retired_at = null, retired_by_actor_id = null`,
    [tx.businessId, personId, kind, checked.normal, checked.value, source],
  );
}

/** Retire this person's live card addresses of one kind (`CARD_SOURCES`), bar `keep`. */
async function retire(
  tx: TenantQuery,
  personId: string,
  kind: string,
  keep: string | null,
  actorId: string,
): Promise<void> {
  await tx.query(
    `update public.person_identifiers
        set retired_at = now(), retired_by_actor_id = $5
      where business_id = $1 and person_id = $2::uuid and kind = $3 and source_system = any($6::text[])
        and retired_at is null and value is distinct from $4`,
    [tx.businessId, personId, kind, keep, actorId, CARD_SOURCES],
  );
}

/** Clear the client's main mark, so the next one can be set under the same lock. */
async function clearMain(tx: TenantQuery, clientId: string): Promise<void> {
  await tx.query('select public.contact_link_set_main($1::uuid, null)', [clientId]);
}

export interface ContactAdd extends ContactCall {
  readonly lines: CheckedLines;
  readonly main: boolean;
  /** Where the address came from; `BY_HAND` unless given. */
  readonly source?: string;
}

/** A new person, their card and identifiers, linked to the client; no login of any kind. */
export async function addContact(
  tx: TenantQuery,
  add: ContactAdd,
): Promise<Refused | { readonly ok: true; readonly personId: string; readonly revision: number }> {
  const locked = await lockClient(tx, add);
  if (locked !== undefined) return locked;
  const personId = randomUUID();
  await tx.query(`insert into public.people (business_id, id, display_name) values ($1, $2, $3)`, [
    tx.businessId,
    personId,
    add.lines.get('name')?.value,
  ]);
  await tx.query(
    `insert into public.records (business_id, id, record_type_id, data)
     select $1, $2::uuid, t.id, $4::jsonb from public.record_types t
      where t.business_id = $1 and t.key = $3`,
    [tx.businessId, personId, PERSON_TYPE_KEY, dataOf(add.lines)],
  );
  for (const [line, checked] of add.lines) {
    // oxlint-disable-next-line no-await-in-loop -- two identifiers at most, one transaction
    await observe(tx, personId, line, checked, add.source);
  }
  if (add.main) await clearMain(tx, add.clientId);
  await tx.query(
    `insert into public.live_record_links
       (business_id, id, link_type, from_record_id, to_record_id, role, is_main)
     values ($1, gen_random_uuid(), $2, $3::uuid, $4::uuid, $5, $6)`,
    [
      tx.businessId,
      CONTACT_LINK,
      add.clientId,
      personId,
      add.lines.get('role')?.value ?? null,
      add.main,
    ],
  );
  return { ok: true, personId, revision: 1 };
}

export interface ContactEnd extends ContactCall {
  readonly personId: string;
}

/** End the link, keeping the person and their identifiers (CR-24): never a delete. */
export async function endContact(
  tx: TenantQuery,
  end: ContactEnd,
): Promise<Refused | { readonly ok: true; readonly wasMain: boolean }> {
  const locked = await lockClient(tx, end);
  if (locked !== undefined) return locked;
  const contact = await lockContact(tx, end.clientId, end.personId);
  if (contact === undefined) return noContact();
  // The live view takes no ended row, so a link is ended only through this definer.
  await tx.query('select public.end_contact_link($1::uuid, $2::uuid)', [
    contact.linkId,
    end.actorId,
  ]);
  return { ok: true, wasMain: contact.isMain };
}

/** Make this contact the client's main contact, moving the mark from whoever held it. */
export async function setMainContact(
  tx: TenantQuery,
  set: ContactEnd,
): Promise<Refused | { readonly ok: true; readonly changed: boolean }> {
  const locked = await lockClient(tx, set);
  if (locked !== undefined) return locked;
  const contact = await lockContact(tx, set.clientId, set.personId);
  if (contact === undefined) return noContact();
  if (contact.isMain) return { ok: true, changed: false };
  await tx.query('select public.contact_link_set_main($1::uuid, $2::uuid)', [
    set.clientId,
    contact.linkId,
  ]);
  return { ok: true, changed: true };
}

export { retire, observe, type LockedContact };
