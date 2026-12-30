-- SPDX-License-Identifier: AGPL-3.0-only
-- #4198: a client's reference file added, noted, finished or removed tells that
-- client's questionnaire readers, through the existing transactional emitter.
-- `reference.list` and `questionnaire.get` ask for the same key at the same
-- client, so the files need no topic of their own and nobody hears more than
-- they did. The signal names the client alone. It carries no file, name, note
-- or uploader; the page reads again through the API, which still gives a
-- client's own login its own files alone.
--
-- `ops_live_emit` sends once per transaction, at commit, and nothing on a
-- rollback. A file's client never changes (20261214070200 grants no update of
-- it), so the row names the one topic. An update that changes nothing is silent.
create function public.live_client_references_emit()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public as $$
begin
  if to_regnamespace('realtime') is null then return null; end if;
  if tg_op = 'UPDATE' then
    if old is not distinct from new then return null; end if;
  end if;
  perform public.ops_live_emit(
    'live:' || (case tg_op when 'DELETE' then old.business_id else new.business_id end)::text
      || ':questionnaire:'
      || (case tg_op when 'DELETE' then old.client_id else new.client_id end)::text,
    'changed');
  return null;
end;
$$;

create trigger live_client_references after insert or update or delete on public.client_references
for each row execute function public.live_client_references_emit();

revoke all on function public.live_client_references_emit() from public;
-- Trigger-only, including on hosted installations.
do $$
declare role_name text;
begin
  foreach role_name in array array['anon','authenticated','service_role','ops_astro_app','ops_astro_live_receiver'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke all on function public.live_client_references_emit() from %I', role_name);
    end if;
  end loop;
end;
$$;
