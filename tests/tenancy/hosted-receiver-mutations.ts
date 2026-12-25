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
  // #3893: a reviewed body may not change, and the new trigger function may not run as its owner.
  'create or replace function storage.foldername(name text) returns text[] language sql immutable as $f$ select null::text[] $f$',
  'create or replace function storage.enforce_versioning_status_transition() returns trigger language plpgsql as $f$ begin return new; end $f$',
  'alter function storage.enforce_versioning_status_transition() security definer',
] as const;

// #3893: Storage's definers pass the reach check only exactly as reviewed.
const asStorage = (sql: string) => `set local role supabase_storage_admin; ${sql}; reset role`;
export const definerPlants: readonly string[] = [
  asStorage(`create function storage.unlisted_definer() returns trigger language plpgsql security definer
      set search_path = pg_catalog as $f$ begin return new; end $f$;
    revoke all on function storage.unlisted_definer() from public;
    create trigger unlisted before update on storage.buckets
      for each row execute function storage.unlisted_definer()`),
  asStorage(
    'create function storage.unlisted_definer() returns int language sql security definer as $f$ select 1 $f$',
  ),
  asStorage(
    'create function storage.reconcile_lifecycle_state(text) returns void language plpgsql security definer set search_path = pg_catalog as $f$ begin return; end $f$',
  ),
  'create or replace function storage.protect_active_lifecycle_states() returns trigger language plpgsql security definer set search_path = pg_catalog as $f$ begin return old; end $f$',
  // The one a trigger's definer calls: unread code would run as that definer's owner.
  'create or replace function storage.reconcile_lifecycle_state(target_bucket_id text, policy_changed boolean) returns void language plpgsql security invoker set search_path = pg_catalog as $f$ begin return; end $f$',
  'alter function storage.wake_lifecycle_state() set search_path = public',
  'alter function storage.wake_lifecycle_state() owner to postgres',
  'grant execute on function storage.reconcile_lifecycle_state(text, boolean) to authenticated',
  'grant execute on function storage.reconcile_lifecycle_state(text, boolean) to public',
  asStorage(`create table storage.other (id text); grant delete on storage.other to authenticated;
    create trigger other before delete on storage.other
      for each row execute function storage.protect_active_lifecycle_states()`),
  asStorage(`create function storage.after_state() returns trigger language plpgsql as $f$ begin return new; end $f$;
    create trigger after_state after update on storage.bucket_lifecycle_states
      for each row execute function storage.after_state()`),
  'create rule quiet as on update to storage.bucket_lifecycle_states do also nothing',
  'grant supabase_storage_admin to postgres',
];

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
