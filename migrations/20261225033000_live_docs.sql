-- SPDX-License-Identifier: AGPL-3.0-only
-- #3202: a Docs folder or page changing tells that business's Docs readers,
-- through the existing transactional emitter. The topic and its admission are
-- already there (20261214065300; `docs.tree`, asked whole by the token mint):
-- Docs are the business's own, so there is one topic for each business and none
-- for a client or a person. The signal names the business alone. It carries no
-- folder, page, title, client or writer; the page re-reads through the API.
--
-- `ops_live_emit` sends once per transaction, at commit, and nothing on a
-- rollback. Every saved version is written beside its page, so the pages'
-- trigger covers `docs_page_versions` and a save counts once.
create function public.live_docs_emit()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public as $$
begin
  if to_regnamespace('realtime') is null then return null; end if;
  perform public.ops_live_emit(
    'live:' || (case tg_op when 'DELETE' then old.business_id else new.business_id end)::text
      || ':docs', 'changed');
  return null;
end;
$$;

create trigger live_docs_folders after insert or update or delete on public.docs_folders
for each row execute function public.live_docs_emit();
create trigger live_docs_pages after insert or update or delete on public.docs_pages
for each row execute function public.live_docs_emit();

revoke all on function public.live_docs_emit() from public;
-- Trigger-only, including on hosted installations.
do $$
declare role_name text;
begin
  foreach role_name in array array['anon','authenticated','service_role','ops_astro_app','ops_astro_live_receiver'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke all on function public.live_docs_emit() from %I', role_name);
    end if;
  end loop;
end;
$$;
