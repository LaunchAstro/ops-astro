// SPDX-License-Identifier: AGPL-3.0-only
export const plants = [
  'alter role ops_astro_live_receiver login',
  'grant ops_astro_live_receiver to authenticator',
  'grant insert on realtime.messages to ops_astro_live_receiver',
  'grant insert(payload) on realtime.messages to ops_astro_live_receiver',
  'create policy receiver_send on realtime.messages for insert to ops_astro_live_receiver with check (true)',
  "set local pgrst.db_schemas = 'public,realtime'",
  "set local pgrst.db_schema = 'public, Realtime'",
  `set local pgrst.db_schemas = 'public,"realtime"'`,
  "set local pgrst.db_schemas = 'public,\u00A0realtime'",
  "alter role authenticator set pgrst.db_schemas = 'public,realtime'",
  "do $$ begin execute format('alter database %I set pgrst.db_extra_search_path = %L',current_database(),'public,realtime'); end $$",
] as const;

export const routinePlants = [
  'create function realtime.unlisted_helper() returns int language sql as $f$ select 1 $f$',
  'alter function realtime.topic() owner to postgres',
  'alter function realtime.topic() security definer',
  'grant execute on function realtime.topic() to postgres with grant option',
  'create function public.unlisted_helper() returns int language sql as $f$ select 1 $f$',
  'create function ops.unlisted_helper() returns int language sql as $f$ select 1 $f$',
] as const;

export const helperPlants = [
  [
    'create function public.ops_live_may_receive(integer) returns boolean language sql as $f$ select true $f$',
    'outside its receive-only profile',
  ],
  [
    'alter function public.ops_live_may_receive(text) owner to supabase_admin',
    'helper owner or ACL',
  ],
  ['grant execute on function public.ops_live_may_receive(text) to anon', 'helper owner or ACL'],
  [
    'alter function public.ops_live_may_receive(text) set search_path = public',
    'helper owner or ACL',
  ],
  [
    'create or replace function public.ops_live_may_receive(topic text) returns boolean language sql security definer set search_path=pg_catalog as $f$ select true $f$',
    'API-role catalogue check failed',
  ],
] as const;
