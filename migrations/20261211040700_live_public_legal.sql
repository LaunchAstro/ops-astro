-- SPDX-License-Identifier: AGPL-3.0-only
-- Only publication of a public document emits this signal. Drafts, approvals
-- and the operators' private runbook cannot be observed by a public reader.
create function public.live_public_legal_emit()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public as $$
begin
  if new.document not in ('client-terms','privacy-policy','data-handling')
    or new.published_at is null then return null; end if;
  if tg_op = 'UPDATE' and old.published_at is not distinct from new.published_at then
    return null;
  end if;
  perform public.ops_live_emit('public-legal:' || new.business_id::text || ':' || new.document, 'changed');
  return null;
end;
$$;
create trigger live_public_legal after insert or update on public.legal_document_versions
for each row execute function public.live_public_legal_emit();
revoke all on function public.live_public_legal_emit() from public;
do $$
declare role_name text;
begin
  foreach role_name in array array['anon','authenticated','service_role','ops_astro_app','ops_astro_live_receiver'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke all on function public.live_public_legal_emit() from %I', role_name);
    end if;
  end loop;
end;
$$;
