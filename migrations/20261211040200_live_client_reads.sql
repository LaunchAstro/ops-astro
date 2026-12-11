-- SPDX-License-Identifier: AGPL-3.0-only
-- CRM and questionnaire invalidations use the existing transactional emitter.
-- Rows never leave the database. Both old and new link endpoints are told;
-- ops_live_emit deduplicates each content-free signal within the transaction.
create function public.live_client_read_changed(business uuid, client uuid)
returns void language plpgsql security definer
set search_path = pg_catalog, public as $$
begin
  if client is null then return; end if;
  perform public.ops_live_emit('live:' || business::text || ':clients', 'changed');
  perform public.ops_live_emit('live:' || business::text || ':client:' || client::text, 'changed');
end;
$$;

create function public.live_client_read_record(business uuid, subject uuid)
returns void language plpgsql security definer
set search_path = pg_catalog, public as $$
declare
  affected uuid;
  kind text;
begin
  if subject is null then return; end if;
  select t.key into kind from public.records r
    join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
    where r.business_id = business and r.id = subject;
  if kind in ('service', 'client_tag') then
    perform public.ops_live_emit('live:' || business::text || ':services', 'changed');
  end if;
  for affected in
    select c.id from public.clients c where c.business_id = business and c.id = subject
    union
    select c.id from public.record_links l
      join public.clients c on c.business_id = l.business_id
        and c.id in (l.from_record_id, l.to_record_id)
      where l.business_id = business and subject in (l.from_record_id, l.to_record_id)
        and l.ended_at is null
  loop
    perform public.live_client_read_changed(business, affected);
    -- Client name/archive, questionnaire record and linked contact changes
    -- affect the questionnaire's checked answer too.
    perform public.ops_live_emit('live:' || business::text || ':questionnaire:' || affected::text, 'changed');
  end loop;
end;
$$;

create function public.live_client_read_emit()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public as $$
declare
  row_data jsonb;
  business uuid;
  subject uuid;
  kind text;
begin
  if to_regnamespace('realtime') is null then return null; end if;
  for row_data in select value from jsonb_array_elements(
    case when tg_op = 'INSERT' then jsonb_build_array(to_jsonb(new))
         when tg_op = 'DELETE' then jsonb_build_array(to_jsonb(old))
         else jsonb_build_array(to_jsonb(old), to_jsonb(new)) end)
  loop
    business := (row_data ->> 'business_id')::uuid;
    if tg_table_name = 'record_links' then
      perform public.live_client_read_record(business, (row_data ->> 'from_record_id')::uuid);
      perform public.live_client_read_record(business, (row_data ->> 'to_record_id')::uuid);
    elsif tg_table_name in ('questionnaire_submissions', 'client_voice_consents', 'invitations') then
      subject := (row_data ->> 'client_id')::uuid;
      if subject is not null then
        if tg_table_name = 'invitations' then
          perform public.ops_live_emit('live:' || business::text || ':client-login:' || subject::text, 'changed');
        else
          perform public.ops_live_emit('live:' || business::text || ':questionnaire:' || subject::text, 'changed');
        end if;
      end if;
    elsif tg_table_name = 'records' then
      select t.key into kind from public.record_types t
        where t.business_id = business and t.id = (row_data ->> 'record_type_id')::uuid;
      if kind not in ('client','person','service','client_tag','brand_voice','website_onboarding') then continue; end if;
      -- A deleted catalogue record may already be absent from records.
      if kind in ('service', 'client_tag') then
        perform public.ops_live_emit('live:' || business::text || ':services', 'changed');
      end if;
      perform public.live_client_read_record(business, (row_data ->> 'id')::uuid);
    elsif tg_table_name in ('field_defs', 'record_types') then
      subject := (row_data ->> case when tg_table_name = 'record_types' then 'id' else 'record_type_id' end)::uuid;
      for subject in select r.id from public.records r
        join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
        where r.business_id = business and r.record_type_id = subject
          and t.key in ('client','person','service','client_tag','brand_voice','website_onboarding')
      loop
        perform public.live_client_read_record(business, subject);
      end loop;
    elsif tg_table_name = 'people' then
      for subject in select i.client_id from public.invitations i
        where i.business_id = business and i.person_id = (row_data ->> 'id')::uuid
          and i.client_id is not null
      loop
        perform public.ops_live_emit('live:' || business::text || ':client-login:' || subject::text, 'changed');
      end loop;
      for subject in select distinct f.record_id from public.record_field_changes f
        join public.actors a on a.business_id = f.business_id and a.id = f.actor_id
        where f.business_id = business and a.person_id = (row_data ->> 'id')::uuid
      loop
        perform public.live_client_read_record(business, subject);
      end loop;
    else
      subject := (row_data ->> case when tg_table_name = 'clients' then 'id' else 'record_id' end)::uuid;
      perform public.live_client_read_record(business, subject);
      if tg_table_name = 'clients' then
        perform public.live_client_read_changed(business, subject);
        perform public.ops_live_emit('live:' || business::text || ':questionnaire:' || subject::text, 'changed');
      end if;
    end if;
  end loop;
  return null;
end;
$$;

create trigger live_client_reads after insert or update or delete on public.clients
for each row execute function public.live_client_read_emit();
create trigger live_client_records after insert or update or delete on public.records
for each row execute function public.live_client_read_emit();
create trigger live_client_links after insert or update or delete on public.record_links
for each row execute function public.live_client_read_emit();
create trigger live_client_history after insert or update or delete on public.record_field_changes
for each row execute function public.live_client_read_emit();
create trigger live_client_external_ids after insert or update or delete on public.record_external_ids
for each row execute function public.live_client_read_emit();
create trigger live_questionnaire_submissions after insert or update or delete on public.questionnaire_submissions
for each row execute function public.live_client_read_emit();
create trigger live_questionnaire_consents after insert or update or delete on public.client_voice_consents
for each row execute function public.live_client_read_emit();
create trigger live_client_layout_fields after insert or update or delete on public.field_defs
for each row execute function public.live_client_read_emit();
create trigger live_client_layout_types after insert or update or delete on public.record_types
for each row execute function public.live_client_read_emit();
create trigger live_client_login_name after update on public.people
for each row execute function public.live_client_read_emit();
create trigger live_client_login after insert or update or delete on public.invitations
for each row execute function public.live_client_read_emit();

revoke all on function public.live_client_read_changed(uuid, uuid),
  public.live_client_read_record(uuid, uuid), public.live_client_read_emit() from public;
-- Definer helpers are trigger-only, including on hosted installations.
do $$
declare role_name text;
begin
  foreach role_name in array array['anon','authenticated','service_role','ops_astro_app','ops_astro_live_receiver'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke all on function public.live_client_read_changed(uuid, uuid), public.live_client_read_record(uuid, uuid), public.live_client_read_emit() from %I', role_name);
    end if;
  end loop;
end;
$$;
