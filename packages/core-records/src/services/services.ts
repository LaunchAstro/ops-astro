// SPDX-License-Identifier: AGPL-3.0-only
//
// The business's services and a client's (#2646; CS-7.7, R-CRM-4). A service
// is a record of the `agency` preset's `service` type, its name once per
// business whatever its case. A business without the type gets it with its
// first service (`installServiceType`). A create then locks the type's row,
// so two creates of one name land one after the other and the second is
// refused by name. A client takes a
// service by a `service` link from its record. Adding or removing one takes
// the client's row lock first and reads its archive and "no agent edits"
// switches in that statement (`lockClient`, as a contact write does); a
// removal deletes the link, as a Wayfinder `blocks` link is deleted, and the
// command's audit event keeps who removed which service from which client.
// A link never ends, so `record_links_only_contact_ends` holds as it was. The
// link type is written out as `'service'` (`SERVICE_LINK`) in each query, so
// the link-read check (#2673) sees a type that never ends.
//
// A service is reached only within this business: an id that is not a live
// service record of it (absent, another business's, a person, a client) is
// SERVICE_NOT_FOUND, one answer for all of them.

import type { TenantQuery } from '../tenancy/database.ts';
import { refuseCommand, type CommandRefusal } from '../register.ts';
import { lockClient, type ContactCall } from '../people/contacts.ts';
import { SERVICE_TYPE_KEY } from './service-type.ts';

type Refused = { readonly ok: false; readonly refusal: CommandRefusal };

/** One answer for a service this business does not hold. */
export const noService = (field = 'serviceRecordId'): CommandRefusal =>
  refuseCommand(
    'SERVICE_NOT_FOUND',
    [field],
    ['This business has no service with that id. Send record.create of type service to make one.'],
  );

/** Whether `id` is a live service record of the session's business. */
export async function isService(tx: TenantQuery, id: string): Promise<boolean> {
  const rows = await tx.query(
    `select 1
       from public.records r
       join public.record_types t
         on t.business_id = r.business_id and t.id = r.record_type_id and t.key = $3
      where r.business_id = $1 and r.id = $2::uuid and r.deleted_at is null`,
    [tx.businessId, id, SERVICE_TYPE_KEY],
  );
  return rows.length > 0;
}

/**
 * The preset's service type and its one field, written once per business: a
 * business that has it already, or makes it at the same moment, changes
 * nothing (a second writer waits on the type's key, then finds it). The rows
 * are the ones migration `20261208180000_service_type` writes.
 */
async function installServiceType(tx: TenantQuery): Promise<void> {
  await tx.query(
    `insert into public.record_types (business_id, id, key, name, origin, retention_class)
     values ($1, gen_random_uuid(), $2, 'Service', 'preset', 'work')
     on conflict (business_id, key) do nothing`,
    [tx.businessId, SERVICE_TYPE_KEY],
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
    [tx.businessId, SERVICE_TYPE_KEY],
  );
}

/** A new service named `name` (trimmed already), or SERVICE_NAME_TAKEN in any letter case. */
export async function createService(
  tx: TenantQuery,
  name: string,
): Promise<Refused | { readonly ok: true; readonly recordId: string }> {
  await installServiceType(tx);
  const [type] = await tx.query<{ readonly id: string }>(
    `select id from public.record_types where business_id = $1 and key = $2 for no key update`,
    [tx.businessId, SERVICE_TYPE_KEY],
  );
  if (type === undefined) throw new Error('createService: the service type was not installed');
  const taken = await tx.query(
    `select 1 from public.records
      where business_id = $1 and record_type_id = $2 and deleted_at is null
        and lower(btrim(data->>'name')) = lower($3)`,
    [tx.businessId, type.id, name],
  );
  if (taken.length > 0) {
    return {
      ok: false,
      refusal: refuseCommand(
        'SERVICE_NAME_TAKEN',
        ['fields'],
        ['This business already has a service of that name. Add that one to the client.'],
      ),
    };
  }
  const [made] = await tx.query<{ readonly id: string }>(
    `insert into public.records (business_id, id, record_type_id, data)
     values ($1, gen_random_uuid(), $2, jsonb_build_object('name', $3::text))
     returning id`,
    [tx.businessId, type.id, name],
  );
  return { ok: true, recordId: String(made?.id) };
}

/** Who adds or removes which service on which client. */
export interface ServiceCall extends ContactCall {
  readonly serviceId: string;
}

type Changed = Refused | { readonly ok: true; readonly changed: boolean };

/** The client locked and the service its business's, or the refusal. */
async function lockBoth(tx: TenantQuery, call: ServiceCall): Promise<Refused | undefined> {
  const locked = await lockClient(tx, call);
  if (locked !== undefined) return locked;
  if (!(await isService(tx, call.serviceId))) return { ok: false, refusal: noService() };
  return undefined;
}

/** The client takes the service; a service it takes already changes nothing. */
export async function addService(tx: TenantQuery, call: ServiceCall): Promise<Changed> {
  const refused = await lockBoth(tx, call);
  if (refused !== undefined) return refused;
  const rows = await tx.query(
    `insert into public.live_record_links (business_id, id, link_type, from_record_id, to_record_id)
     values ($1, gen_random_uuid(), 'service', $2::uuid, $3::uuid)
     on conflict (business_id, link_type, from_record_id, to_record_id) where ended_at is null
     do nothing
     returning id`,
    [tx.businessId, call.clientId, call.serviceId],
  );
  return { ok: true, changed: rows.length > 0 };
}

/** The client no longer takes the service; the service stays. One it does not take changes nothing. */
export async function removeService(tx: TenantQuery, call: ServiceCall): Promise<Changed> {
  const refused = await lockBoth(tx, call);
  if (refused !== undefined) return refused;
  const rows = await tx.query(
    `delete from public.live_record_links
      where business_id = $1 and link_type = 'service' and from_record_id = $2::uuid
        and to_record_id = $3::uuid
     returning id`,
    [tx.businessId, call.clientId, call.serviceId],
  );
  return { ok: true, changed: rows.length > 0 };
}

/** One service a client takes, as `record.get` lists it. */
export interface ServiceView {
  readonly recordId: string;
  readonly name: string;
}

/**
 * The business's live services by name (#2703), the list a client's card
 * picks from: this business's alone, names only.
 */
export async function listBusinessServices(tx: TenantQuery): Promise<readonly ServiceView[]> {
  return await tx.query<ServiceView>(
    `select r.id::text as "recordId", r.data->>'name' as name
       from public.records r
       join public.record_types t
         on t.business_id = r.business_id and t.id = r.record_type_id and t.key = $2
      where r.business_id = $1 and r.deleted_at is null
      order by lower(r.data->>'name'), r.id`,
    [tx.businessId, SERVICE_TYPE_KEY],
  );
}

/** The services a client takes, by name. */
export async function listServices(
  tx: TenantQuery,
  clientId: string,
): Promise<readonly ServiceView[]> {
  return await tx.query<ServiceView>(
    `select r.id::text as "recordId", r.data->>'name' as name
       from public.live_record_links l
       join public.records r
         on r.business_id = l.business_id and r.id = l.to_record_id and r.deleted_at is null
      where l.business_id = $1 and l.link_type = 'service' and l.from_record_id = $2::uuid
      order by lower(r.data->>'name'), r.id`,
    [tx.businessId, clientId],
  );
}
