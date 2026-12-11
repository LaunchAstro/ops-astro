// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's tags. A client tag is a record of
// the `agency` preset's `client_tag` type, its name once per business
// whatever its case, and a client carries one by a `tag` link from its
// record, as it takes a service (`../services/services.ts`). Client tags are
// their own list: the task tags in `public.tags` are never read or written
// here, so a task tag is never offered or taken for a client.
//
// Adding a tag by name takes the business's tag of that name or makes it, so
// a tag typed twice, or by two people at once, is one tag. A new name requires
// person authority across the business. Every assignment write takes
// the client's row lock first and reads its archive and "no agent edits"
// switches in that statement (`lockClient`), so a refusal writes nothing,
// not even the type or a new tag. A business without the type gets it with
// its first tag (`installTagType`; no migration). A make then locks the
// type's row, so two makes of one name land one after the other and the
// second finds the first. A removal deletes the link, as a service's is
// deleted; the tag stays. The link type is written out as `'tag'` in each
// query, so the link-read check (#2673) sees a type that never ends.
//
// A tag is reached only within this business: an id that is not a live
// client tag record of it (absent, another business's, a task tag, a
// service, a person, a client) is CLIENT_TAG_NOT_FOUND, one answer for all.

import type { TenantQuery } from '../tenancy/database.ts';
import { refuseCommand, type CommandRefusal } from '../register.ts';
import { lockClient, type ContactCall } from '../people/contacts.ts';
import { CLIENT_TAG_TYPE_KEY } from './client-tag-type.ts';

type Refused = { readonly ok: false; readonly refusal: CommandRefusal };

/** One answer for a tag this business does not hold as a client tag. */
export const noClientTag = (field = 'tagRecordId'): CommandRefusal =>
  refuseCommand(
    'CLIENT_TAG_NOT_FOUND',
    [field],
    [
      'This business has no client tag with that id. Send record.create of type client_tag with the tag name to add it.',
    ],
  );

/** Whether `id` is a live client tag record of the session's business. */
export async function isClientTag(tx: TenantQuery, id: string, lock = false): Promise<boolean> {
  const rows = await tx.query(
    `select 1
       from public.records r
       join public.record_types t
         on t.business_id = r.business_id and t.id = r.record_type_id and t.key = $3
      where r.business_id = $1 and r.id = $2::uuid and r.deleted_at is null
      ${lock ? 'for share of r' : ''}`,
    [tx.businessId, id, CLIENT_TAG_TYPE_KEY],
  );
  return rows.length > 0;
}

/**
 * The preset's client tag type and its one field, written once per business:
 * a business that has it already, or makes it at the same moment, changes
 * nothing (a second writer waits on the type's key, then finds it).
 */
async function installTagType(tx: TenantQuery): Promise<void> {
  await tx.query(
    `insert into public.record_types (business_id, id, key, name, origin, retention_class)
     values ($1, gen_random_uuid(), $2, 'Client tag', 'preset', 'work')
     on conflict (business_id, key) do nothing`,
    [tx.businessId, CLIENT_TAG_TYPE_KEY],
  );
  await tx.query(
    `insert into public.field_defs
       (business_id, id, record_type_id, key, label, value_type, slot, write_mode,
        owning_operation, escalating_operation, visibility_class, searchable,
        unique_value, origin)
     select t.business_id, gen_random_uuid(), t.id, 'name', 'Name', 'text', null, 'generic',
            null, null, 'internal', false, false, 'preset'
       from public.record_types t
      where t.business_id = $1 and t.key = $2
     on conflict (business_id, record_type_id, key) do nothing`,
    [tx.businessId, CLIENT_TAG_TYPE_KEY],
  );
}

/** Serialises name creation and management within this business. */
export async function lockClientTagType(tx: TenantQuery): Promise<string | undefined> {
  const [type] = await tx.query<{ readonly id: string }>(
    `select id from public.record_types where business_id = $1 and key = $2 for no key update`,
    [tx.businessId, CLIENT_TAG_TYPE_KEY],
  );
  return type?.id;
}

export const cannotCreateClientTag = (): CommandRefusal =>
  refuseCommand(
    'SCOPE_NOT_GRANTED',
    [],
    [
      'Only a person with record:write on the whole business can create client tag names. Pick an existing tag.',
    ],
  );

export type AuthoriseTagCreation = () => Promise<CommandRefusal | undefined>;

/** The business's tag named `name` in any letter case, made when it has none. */
async function tagNamed(
  tx: TenantQuery,
  name: string,
  authorise?: AuthoriseTagCreation,
): Promise<Refused | { readonly id: string; readonly made: boolean }> {
  await installTagType(tx);
  const typeId = await lockClientTagType(tx);
  if (typeId === undefined) throw new Error('tagNamed: the client tag type was not installed');
  const [held] = await tx.query<{ readonly id: string }>(
    `select id::text as id from public.records
      where business_id = $1 and record_type_id = $2 and deleted_at is null
        and lower(btrim(data->>'name')) = lower($3)
      order by created_at, id
      limit 1`,
    [tx.businessId, typeId, name],
  );
  if (held !== undefined) return { id: held.id, made: false };
  const lost = authorise === undefined ? cannotCreateClientTag() : await authorise();
  if (lost !== undefined) return { ok: false, refusal: lost };
  const [made] = await tx.query<{ readonly id: string }>(
    `insert into public.records (business_id, id, record_type_id, data)
     values ($1, gen_random_uuid(), $2, jsonb_build_object('name', $3::text))
     returning id::text as id`,
    [tx.businessId, typeId, name],
  );
  return { id: String(made?.id), made: true };
}

/** Who adds or removes which tag on which client. */
export interface ClientTagCall extends ContactCall {
  readonly tagId: string;
}

type Changed = Refused | { readonly ok: true; readonly changed: boolean };

async function link(tx: TenantQuery, clientId: string, tagId: string): Promise<boolean> {
  const rows = await tx.query(
    `insert into public.live_record_links (business_id, id, link_type, from_record_id, to_record_id)
     values ($1, gen_random_uuid(), 'tag', $2::uuid, $3::uuid)
     on conflict (business_id, link_type, from_record_id, to_record_id) where ended_at is null
     do nothing
     returning id`,
    [tx.businessId, clientId, tagId],
  );
  return rows.length > 0;
}

/**
 * The client carries the business's tag named `name` (trimmed already),
 * made first when the business has none of that name in any case.
 */
export async function addClientTagNamed(
  tx: TenantQuery,
  call: ContactCall,
  name: string,
  authorise?: AuthoriseTagCreation,
): Promise<
  | Refused
  | { readonly ok: true; readonly tagId: string; readonly made: boolean; readonly linked: boolean }
> {
  const refused = await lockClient(tx, call);
  if (refused !== undefined) return refused;
  const tag = await tagNamed(tx, name, call.byAgent ? undefined : authorise);
  if ('refusal' in tag) return tag;
  return { ok: true, tagId: tag.id, made: tag.made, linked: await link(tx, call.clientId, tag.id) };
}

/** The client locked and the tag its business's, or the refusal. */
async function lockBoth(tx: TenantQuery, call: ClientTagCall): Promise<Refused | undefined> {
  const locked = await lockClient(tx, call);
  if (locked !== undefined) return locked;
  if (!(await isClientTag(tx, call.tagId, true))) return { ok: false, refusal: noClientTag() };
  return undefined;
}

/** The client carries the tag; one it carries already changes nothing. */
export async function addClientTag(tx: TenantQuery, call: ClientTagCall): Promise<Changed> {
  const refused = await lockBoth(tx, call);
  if (refused !== undefined) return refused;
  return { ok: true, changed: await link(tx, call.clientId, call.tagId) };
}

/** The client no longer carries the tag; the tag stays. One it does not carry changes nothing. */
export async function removeClientTag(tx: TenantQuery, call: ClientTagCall): Promise<Changed> {
  const refused = await lockBoth(tx, call);
  if (refused !== undefined) return refused;
  const rows = await tx.query(
    `delete from public.live_record_links
      where business_id = $1 and link_type = 'tag' and from_record_id = $2::uuid
        and to_record_id = $3::uuid
     returning id`,
    [tx.businessId, call.clientId, call.tagId],
  );
  return { ok: true, changed: rows.length > 0 };
}

/** One client tag, by name. */
export interface ClientTagView {
  readonly recordId: string;
  readonly name: string;
}

/** Live client tags and revisions for optimistic management; no client assignments are exposed. */
export async function listBusinessClientTags(
  tx: TenantQuery,
): Promise<readonly (ClientTagView & { readonly revision: number })[]> {
  return await tx.query<ClientTagView & { readonly revision: number }>(
    `select r.id::text as "recordId", r.data->>'name' as name, r.revision::int as revision
       from public.records r
       join public.record_types t
         on t.business_id = r.business_id and t.id = r.record_type_id and t.key = $2
      where r.business_id = $1 and r.deleted_at is null
      order by lower(r.data->>'name'), r.id`,
    [tx.businessId, CLIENT_TAG_TYPE_KEY],
  );
}

/** The tags a client carries, by name. */
export async function listClientTags(
  tx: TenantQuery,
  clientId: string,
): Promise<readonly ClientTagView[]> {
  return await tx.query<ClientTagView>(
    `select r.id::text as "recordId", r.data->>'name' as name
       from public.live_record_links l
       join public.records r
         on r.business_id = l.business_id and r.id = l.to_record_id and r.deleted_at is null
      where l.business_id = $1 and l.link_type = 'tag' and l.from_record_id = $2::uuid
      order by lower(r.data->>'name'), r.id`,
    [tx.businessId, clientId],
  );
}
