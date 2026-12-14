-- SPDX-License-Identifier: AGPL-3.0-only
-- Descriptions stay in record data and consume no indexed slot.
do $$
begin
  if exists (
    select 1 from public.field_defs f
    join public.record_types t on t.business_id = f.business_id and t.id = f.record_type_id
    where t.key = 'team_conversation' and f.key = 'chat_about' and f.origin <> 'core'
  ) then
    raise exception 'chat_about is already owned by a non-core field'
      using errcode = 'check_violation';
  end if;
end;
$$;

insert into public.field_defs
  (business_id, id, record_type_id, key, label, value_type, slot, write_mode,
   owning_operation, escalating_operation, visibility_class, searchable, unique_value, origin)
select t.business_id, gen_random_uuid(), t.id, 'chat_about', 'Description', 'text', null,
       'system', null, null, 'internal', false, false, 'core'
from public.record_types t
where t.key = 'team_conversation' and not exists (
  select 1 from public.field_defs f
  where f.business_id = t.business_id and f.record_type_id = t.id and f.key = 'chat_about'
);
