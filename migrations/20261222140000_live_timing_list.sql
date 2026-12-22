-- SPDX-License-Identifier: AGPL-3.0-only
-- #3660, owner decision Q77: owners and admins see who is timing what now, on
-- one live list. A timer starting, stopping or changing tells the business's
-- `timing` topic at commit; the message carries no time and no person. The API
-- mints that topic to an owner or admin of the business alone
-- (`live-domains.ts`).
--
-- The receive policy below is 20261214065300's, unchanged but for one added
-- name, `timing`, in its business-wide list. CREATE OR REPLACE keeps the
-- function's existing ACL (execute for the live receiver alone, from
-- 20261221045329_live_receiver_role); this grants nothing.

create or replace function public.ops_live_may_receive(topic text)
  returns boolean
  language sql
  stable
  security definer
  set search_path = pg_catalog
as $$
  select coalesce((
    select claims ->> 'iss' = 'ops-astro-live'
       and claims ->> 'aud' = 'ops-live'
       and jsonb_typeof(claims -> 'exp') = 'number'
       and (claims ->> 'exp')::numeric > extract(epoch from statement_timestamp())
       and jsonb_typeof(claims -> 'ops_live' -> 't') = 'array'
       and (claims -> 'ops_live' -> 't') ? topic
       and split_part(topic, ':', 2) = claims -> 'ops_live' ->> 'b'
       and (((claims -> 'ops_live' -> 'public') is distinct from 'true'::jsonb
         and topic ~ ('^live:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:'
                    '(board|settings|clients|services|docs|access|people|secrets|automation|connections|operations|finance|allowance|corrections|timing|(party|map|task|conversation|person|client|questionnaire|client-login|review|agent-conversation|finance|connections|secrets|correction|account|agents|agent-history):'
                    '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$'))
         or ((claims -> 'ops_live' -> 'public') = 'true'::jsonb
          and topic ~ '^public-legal:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:(client-terms|privacy-policy|data-handling)$'))
      from (select case when pg_input_is_valid(raw, 'jsonb') then raw::jsonb end as claims
              from (select nullif(current_setting('request.jwt.claims', true), '') as raw) given
           ) parsed
     where jsonb_typeof(claims) = 'object'
  ), false)
$$;

-- The emitter: as its owner, since nothing else may call `ops_live_emit`.
create function public.live_timing_changed()
  returns trigger
  language plpgsql
  security definer
  set search_path = pg_catalog, public
as $$
begin
  if to_regnamespace('realtime') is null then
    return null;
  end if;
  perform public.ops_live_emit('live:' || new.business_id::text || ':timing', 'changed');
  return null;
end;
$$;

create trigger time_entries_live_timing after insert or update on public.time_entries
  for each row execute function public.live_timing_changed();

-- No application, browser or hosted role can call the emitter directly.
revoke all on function public.live_timing_changed() from public, ops_astro_app;
do $$ declare role_name text; begin
  foreach role_name in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke all on function public.live_timing_changed() from %I', role_name);
    end if;
  end loop;
end $$;
