-- SPDX-License-Identifier: AGPL-3.0-only
-- Extend names only. CREATE OR REPLACE keeps the function's existing ACL (execute
-- for authenticated alone, from 20261207100000_live_realtime_publish and
-- 20261208130000_api_roles_public_revoke); this grants no Data API or publishing access.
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
                    '(board|settings|clients|services|docs|access|people|secrets|automation|connections|operations|finance|allowance|corrections|(party|map|task|conversation|person|client|questionnaire|client-login|review|agent-conversation|finance|connections|secrets|correction|account|agents|agent-history):'
                    '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$'))
         or ((claims -> 'ops_live' -> 'public') = 'true'::jsonb
          and topic ~ '^public-legal:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:(client-terms|privacy-policy|data-handling)$'))
      from (select case when pg_input_is_valid(raw, 'jsonb') then raw::jsonb end as claims
              from (select nullif(current_setting('request.jwt.claims', true), '') as raw) given
           ) parsed
     where jsonb_typeof(claims) = 'object'
  ), false)
$$;
