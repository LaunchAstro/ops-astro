-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261208180000 service type (#2646; CS-7.7, R-CRM-4 finding 3).
--
-- A service the business sells is a record of the `service` type, and a
-- client's services are `service` links from the client's record to those
-- records, so "clients with service X" is one hop. The type carries a display
-- name and nothing else, in `data` with no slot (R-CRM-4 census: "Tag and
-- service types: display name only, 0 slots").
--
-- It is the `agency` preset's, as the client type is (origin `preset`), never
-- the task spine's: a business that keeps no clients has none. This migration
-- writes it for each business that has the client type; any other business
-- gets the same rows with the first service it makes (`createService`,
-- `packages/core-records/src/services/services.ts`). Data rows only: no
-- table, column, index, function, grant or policy changes, and
-- `record_links` is untouched (a service link never ends; removing one
-- deletes it).

insert into public.record_types (business_id, id, key, name, origin, retention_class)
select t.business_id, gen_random_uuid(), 'service', 'Service', 'preset', 'work'
  from public.record_types t
 where t.key = 'client'
   and not exists (
     select 1 from public.record_types s
      where s.business_id = t.business_id and s.key = 'service'
   );

-- The type's one field, `name`, in `data`: shown, never filtered (R-CRM-4).
insert into public.field_defs
  (business_id, id, record_type_id, key, label, value_type, slot, write_mode,
   owning_operation, escalating_operation, visibility_class, searchable,
   unique_value, origin)
select t.business_id, gen_random_uuid(), t.id, 'name', 'Name', 'text', null, 'generic',
       null, null, 'internal', false, false, 'preset'
  from public.record_types t
 where t.key = 'service'
   and not exists (
     select 1 from public.field_defs d
      where d.business_id = t.business_id and d.record_type_id = t.id and d.key = 'name'
   );
