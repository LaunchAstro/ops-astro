// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's contacts as its record shows them (CS-7.10, CS-7.11): each live
// contact's card, the main contact first, then in the order they were added.
// The card's configurable lines are drawn from the person type's field
// definitions, in their order, with each line's label, so a preset's extra
// person field shows with no code change (RC-1, RC-21). An archived client's
// contacts read; nothing here writes. Ended links are history and not listed,
// and neither is a teammate or a record that is not a person's card: the list
// shows only whom the card writes can reach (`contact-locks.ts`).

import type { TenantQuery } from '../tenancy/database.ts';
import { CARD_SOURCES, CONTACT_LINK } from './contacts.ts';
import { PERSON_FIELDS, PERSON_TYPE_KEY } from './person-type.ts';
import { NOT_A_MEMBER } from './contact-locks.ts';

export interface ContactLineView {
  readonly key: string;
  readonly label: string;
  readonly value: string | null;
}

export interface ContactView {
  readonly personId: string;
  readonly name: string;
  readonly role: string | null;
  readonly isMain: boolean;
  readonly email: string | null;
  readonly phone: string | null;
  /** The person type's fields, in definition order. */
  readonly lines: readonly ContactLineView[];
  readonly revision: number;
  readonly startedAt: string;
}

interface ContactRow {
  readonly person_id: string;
  readonly name: string;
  readonly role: string | null;
  readonly is_main: boolean;
  readonly email: string | null;
  readonly phone: string | null;
  readonly data: Readonly<Record<string, unknown>>;
  readonly revision: string;
  readonly started_at: string;
}

const ADDRESS_OF = (
  kind: string,
): string => `(select i.observed_value from public.person_identifiers i
        where i.business_id = l.business_id and i.person_id = l.to_record_id and i.kind = '${kind}'
          and i.source_system = any($4::text[]) and i.retired_at is null
        order by i.last_observed_at desc, i.id limit 1)`;

/** The core lines in the card's order; a preset's own lines follow, oldest first. */
const rankOf = (key: string): number => {
  const at = PERSON_FIELDS.findIndex((field) => field.key === key);
  return at === -1 ? PERSON_FIELDS.length : at;
};

/** The person type's live fields, in the card's order. */
async function personLines(tx: TenantQuery): Promise<readonly { key: string; label: string }[]> {
  const rows = await tx.query<{ key: string; label: string }>(
    `select f.key, f.label from public.field_defs f
       join public.record_types t on t.business_id = f.business_id and t.id = f.record_type_id
      where f.business_id = $1 and t.key = $2 and f.deactivated_at is null
      order by f.created_at, f.key`,
    [tx.businessId, PERSON_TYPE_KEY],
  );
  return rows.toSorted((a, b) => rankOf(a.key) - rankOf(b.key));
}

/** The client's live contacts; empty for a client with none, or none this business holds. */
export async function listContacts(
  tx: TenantQuery,
  clientId: string,
): Promise<readonly ContactView[]> {
  const rows = await tx.query<ContactRow>(
    `select l.to_record_id::text as person_id, p.display_name as name, l.role, l.is_main,
            ${ADDRESS_OF('email')} as email, ${ADDRESS_OF('phone')} as phone,
            r.data, r.revision::text as revision, l.started_at::text as started_at
       from public.live_record_links l
       join public.people p on p.business_id = l.business_id and p.id = l.to_record_id
       join public.records r on r.business_id = l.business_id and r.id = l.to_record_id
        and r.deleted_at is null
       join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
        and t.key = $5
      where l.business_id = $1 and l.link_type = $2 and l.from_record_id = $3::uuid
        and ${NOT_A_MEMBER}
      order by l.is_main desc, l.started_at, l.id`,
    [tx.businessId, CONTACT_LINK, clientId, CARD_SOURCES, PERSON_TYPE_KEY],
  );
  const lines = await personLines(tx);
  return rows.map((row) => ({
    personId: row.person_id,
    name: row.name,
    role: row.role,
    isMain: row.is_main,
    email: row.email,
    phone: row.phone,
    lines: lines.map(({ key, label }) => {
      const value = row.data[key];
      return { key, label, value: typeof value === 'string' ? value : null };
    }),
    revision: Number(row.revision),
    startedAt: row.started_at,
  }));
}
