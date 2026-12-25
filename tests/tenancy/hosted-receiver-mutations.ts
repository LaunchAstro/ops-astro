// SPDX-License-Identifier: AGPL-3.0-only
export const plants = [
  'alter role ops_astro_live_receiver login',
  'grant ops_astro_live_receiver to authenticator',
  'grant insert on realtime.messages to ops_astro_live_receiver',
  'grant insert(payload) on realtime.messages to ops_astro_live_receiver',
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
  // MIGFAIL1055: Storage's pinned routines, by exact signature, owner, security, grant and USAGE.
  'set local role supabase_storage_admin; create function storage.unlisted_helper() returns int language sql as $f$ select 1 $f$; reset role',
  'set local role supabase_storage_admin; create function storage.foldername(integer) returns text[] language sql as $f$ select null::text[] $f$; reset role',
  'create function storage.supabase_admin_helper() returns int language sql as $f$ select 1 $f$',
  'alter function storage.foldername(text) security definer',
  'alter function storage.foldername(text) owner to postgres',
  'grant execute on function storage.foldername(text) to postgres with grant option',
  'grant usage on schema storage to ops_astro_live_receiver',
] as const;

// The API catalogue checks permissive policies and pg_get_functiondef (including
// SET search_path) before the receiver checks its write paths and helper ACL.
const livePolicyRefusal =
  'API-role catalogue check failed: ops_live_receive on realtime.messages, for SELECT, to ops_astro_live_receiver';

export const cataloguePlants: readonly (readonly [plant: string, refusal: string])[] = [
  [
    'create policy receiver_send on realtime.messages for insert to ops_astro_live_receiver with check (true)',
    'API-role catalogue check failed: receiver_send on realtime.messages, for INSERT, to ops_astro_live_receiver',
  ],
  [
    'create function public.ops_live_may_receive(integer) returns boolean language sql as $f$ select true $f$',
    'outside its receive-only profile',
  ],
  [
    'alter function public.ops_live_may_receive(text) owner to supabase_admin',
    'helper owner or ACL',
  ],
  ['grant execute on function public.ops_live_may_receive(text) to anon', 'helper owner or ACL'],
  ['alter function public.ops_live_may_receive(text) set search_path = public', livePolicyRefusal],
  [
    'create or replace function public.ops_live_may_receive(topic text) returns boolean language sql security definer set search_path=pg_catalog as $f$ select true $f$',
    livePolicyRefusal,
  ],
] as const;
