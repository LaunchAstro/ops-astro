-- SPDX-License-Identifier: AGPL-3.0-only
-- After hosted-storage.sql: Supabase Storage's migrations 74 to 83, as production took them on
-- 25 December 2026 (#3893): four routines with new bodies, five new ones, and the two tables and the
-- triggers the definers need. The eight pinned by body are the provider's own text (Apache-2.0,
-- https://github.com/supabase/storage, migrations/tenant); delete_lifecycle_objects is a stand-in.
set check_function_bodies = off;
set role supabase_storage_admin;
create function storage."delete_lifecycle_objects"(object_ids uuid[]) returns TABLE(id uuid, is_delete_marker boolean, metadata jsonb) language plpgsql as $f$ begin return; end $f$;
revoke all on function storage.delete_lifecycle_objects(uuid[]) from public;
grant execute on function storage.delete_lifecycle_objects(uuid[]) to service_role;
create table storage.buckets (id text primary key, name text not null, versioning_status text not null default 'DISABLED', lifecycle_configuration jsonb, lifecycle_configuration_generation uuid);
create table storage.bucket_lifecycle_states (bucket_id text primary key references storage.buckets(id) on delete cascade, generation uuid, next_run_at timestamptz, claim_id uuid, claim_until timestamptz, continuation jsonb, last_error jsonb, failure_count integer not null default 0, updated_at timestamptz not null default now());
alter table storage.buckets enable row level security;
alter table storage.bucket_lifecycle_states enable row level security;
grant select, insert, update, delete on storage.buckets to anon, authenticated, service_role;
grant all on storage.bucket_lifecycle_states to service_role;
CREATE OR REPLACE FUNCTION storage.enforce_bucket_lifecycle_service_role()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF current_user::text IS DISTINCT FROM TG_ARGV[0] THEN
    -- Keep this check AFTER caller RLS accepts the proposed row. The API
    -- recognizes this exact signal after rolling back its permission probe.
    RAISE EXCEPTION 'bucket control columns may only be changed by the configured storage service role'
      USING ERRCODE = 'PST01',
            SCHEMA = TG_TABLE_SCHEMA,
            TABLE = TG_TABLE_NAME,
            CONSTRAINT = TG_NAME;
  END IF;

  RETURN NULL;
END;
$$;
CREATE OR REPLACE FUNCTION storage.enforce_versioning_status_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.versioning_status = OLD.versioning_status THEN
        RETURN NEW;
    END IF;

    IF NEW.versioning_status = 'DISABLED' OR
       (OLD.versioning_status = 'DISABLED' AND NEW.versioning_status = 'SUSPENDED') THEN
        RAISE EXCEPTION 'Cannot transition bucket versioning status from % to %',
            OLD.versioning_status, NEW.versioning_status;
    END IF;

    RETURN NEW;
END;
$$;
CREATE OR REPLACE FUNCTION storage.foldername(name text)
    RETURNS text[]
    LANGUAGE sql
    IMMUTABLE
    PARALLEL SAFE
AS $function$
    SELECT (string_to_array(name, '/'))[1 : array_length(string_to_array(name, '/'), 1) - 1]
$function$;
CREATE OR REPLACE FUNCTION storage.filename(name text)
    RETURNS text
    LANGUAGE sql
    IMMUTABLE
    PARALLEL SAFE
AS $function$
    SELECT (string_to_array(name, '/'))[array_length(string_to_array(name, '/'), 1)]
$function$;
CREATE OR REPLACE FUNCTION storage.extension(name text)
    RETURNS text
    LANGUAGE sql
    IMMUTABLE
    PARALLEL SAFE
AS $function$
    SELECT reverse(split_part(reverse((string_to_array(name, '/'))[array_length(string_to_array(name, '/'), 1)]), '.', 1))
$function$;
CREATE OR REPLACE FUNCTION storage.protect_active_lifecycle_states()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM storage.bucket_lifecycle_states
        WHERE bucket_id = OLD.id
          AND NOT (
              continuation IS NULL
              OR (continuation @> '{"continuationVersion": 1}' AND continuation #> '{batch,inFlight}' IS NULL)
          )
    ) THEN
        RAISE EXCEPTION 'update or delete on table "buckets" violates foreign key constraint "bucket_lifecycle_states_bucket_id_fkey" on table "bucket_lifecycle_states"'
            USING ERRCODE = 'foreign_key_violation',
                  DETAIL = format('Key (id)=(%s) is still referenced from table "bucket_lifecycle_states".', OLD.id),
                  SCHEMA = 'storage',
                  TABLE = 'bucket_lifecycle_states',
                  CONSTRAINT = 'bucket_lifecycle_states_bucket_id_fkey';
    END IF;
    RETURN OLD;
END;
$$;
CREATE OR REPLACE FUNCTION storage.reconcile_lifecycle_state(target_bucket_id text, policy_changed boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
    bucket storage.buckets%ROWTYPE;
    active boolean;
    idle boolean;
    state_generation uuid;
BEGIN
    SELECT * INTO bucket FROM storage.buckets WHERE id = target_bucket_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RETURN;
    END IF;

    SELECT continuation IS NULL OR (
               continuation @> '{"continuationVersion": 1}'
               AND continuation #> '{batch,inFlight}' IS NULL
           ), generation
    INTO idle, state_generation
    FROM storage.bucket_lifecycle_states
    WHERE bucket_id = target_bucket_id
    FOR UPDATE;

    IF bucket.lifecycle_configuration IS NULL THEN
        DELETE FROM storage.bucket_lifecycle_states
        WHERE bucket_id = target_bucket_id
          AND idle IS TRUE;

        UPDATE storage.bucket_lifecycle_states
        SET next_run_at = clock_timestamp(), updated_at = clock_timestamp()
        WHERE bucket_id = target_bucket_id
          AND idle IS NOT TRUE;
        RETURN;
    END IF;

    active := bucket.versioning_status <> 'DISABLED'
        AND bucket.lifecycle_configuration @> '{"rules":[{"status":"Enabled"}]}'::jsonb;

    -- The state row records the generation it was reconciled with so callers need not detect
    -- policy changes. Rows without a recorded generation keep their work.
    policy_changed := policy_changed OR (
        state_generation IS NOT NULL AND state_generation <> bucket.lifecycle_configuration_generation
    );

    INSERT INTO storage.bucket_lifecycle_states AS state (bucket_id, generation, next_run_at)
    VALUES (bucket.id, bucket.lifecycle_configuration_generation, CASE WHEN active THEN clock_timestamp() END)
    ON CONFLICT (bucket_id) DO UPDATE
    SET next_run_at = CASE
            WHEN policy_changed THEN
                CASE WHEN active OR idle IS NOT TRUE THEN clock_timestamp() END
            ELSE EXCLUDED.next_run_at
        END,
        generation = EXCLUDED.generation,
        claim_id = CASE WHEN policy_changed AND idle IS TRUE
                        THEN NULL ELSE state.claim_id END,
        claim_until = CASE WHEN policy_changed AND idle IS TRUE
                           THEN NULL ELSE state.claim_until END,
        continuation = CASE WHEN policy_changed AND idle IS TRUE
                            THEN NULL ELSE state.continuation END,
        failure_count = CASE WHEN policy_changed AND idle IS TRUE
                             THEN 0 ELSE state.failure_count END,
        last_error = CASE WHEN policy_changed AND idle IS TRUE
                          THEN NULL ELSE state.last_error END,
        updated_at = clock_timestamp()
    WHERE policy_changed OR (state.next_run_at IS NULL AND EXCLUDED.next_run_at IS NOT NULL);
END;
$$;
CREATE OR REPLACE FUNCTION storage.wake_lifecycle_state()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
    IF TG_OP = 'INSERT' AND NEW.lifecycle_configuration IS NULL THEN
        RETURN NEW;
    END IF;

    PERFORM storage.reconcile_lifecycle_state(NEW.id, false);
    RETURN NEW;
END;
$$;
revoke all on function storage.protect_active_lifecycle_states() from public;
revoke all on function storage.wake_lifecycle_state() from public;
revoke all on function storage.reconcile_lifecycle_state(text, boolean) from public;
grant execute on function storage.reconcile_lifecycle_state(text, boolean) to service_role;
create trigger enforce_versioning_status_transition before update of versioning_status on storage.buckets
  for each row execute function storage.enforce_versioning_status_transition();
create trigger protect_active_lifecycle_states before delete on storage.buckets
  for each row execute function storage.protect_active_lifecycle_states();
create trigger wake_lifecycle_on_versioning_enable after update of versioning_status on storage.buckets
  for each row when (new.lifecycle_configuration is not null) execute function storage.wake_lifecycle_state();
create trigger wake_lifecycle_on_policy_write after insert or update of lifecycle_configuration_generation on storage.buckets
  for each row execute function storage.wake_lifecycle_state();
reset role;
