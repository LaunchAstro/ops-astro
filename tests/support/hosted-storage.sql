-- SPDX-License-Identifier: AGPL-3.0-only
-- Supabase Storage routines as production carries them (read 2026-12-25, MIGFAIL1055): the exact
-- signatures, owner, security (invoker) and ACL (null: PostgreSQL gives PUBLIC EXECUTE by default).
-- This is its migration 73; hosted-storage-83.sql is the update of 25 December 2026 (#3893).
-- Bodies are stand-ins where the checks pin the signature alone. The last four are pinned by body
-- too, so they are the provider's own text (Apache-2.0, https://github.com/supabase/storage).
set check_function_bodies = off;
set role supabase_storage_admin;
create function storage."allow_any_operation"(expected_operations text[]) returns boolean language plpgsql as $f$ begin return null; end $f$;
create function storage."allow_only_operation"(expected_operation text) returns boolean language plpgsql as $f$ begin return null; end $f$;
create function storage."can_insert_object"(bucketid text, name text, owner uuid, metadata jsonb) returns void language plpgsql as $f$ begin return; end $f$;
create function storage."enforce_bucket_name_length"() returns trigger language plpgsql as $f$ begin return null; end $f$;
create function storage."get_common_prefix"(p_key text, p_prefix text, p_delimiter text) returns text language plpgsql as $f$ begin return null; end $f$;
create function storage."get_size_by_bucket"(noncurrent_versions text DEFAULT 'include'::text, delete_markers text DEFAULT 'include'::text) returns TABLE(size bigint, bucket_id text) language plpgsql as $f$ begin return; end $f$;
create function storage."list_multipart_uploads_with_delimiter"(bucket_id text, prefix_param text, delimiter_param text, max_keys integer DEFAULT 100, next_key_token text DEFAULT ''::text, next_upload_token text DEFAULT ''::text, raw_prefix_param text DEFAULT NULL::text) returns TABLE(key text, id text, created_at timestamp with time zone) language plpgsql as $f$ begin return; end $f$;
create function storage."list_objects_with_delimiter"(_bucket_id text, prefix_param text, delimiter_param text, max_keys integer DEFAULT 100, start_after text DEFAULT ''::text, next_token text DEFAULT ''::text, sort_order text DEFAULT 'asc'::text, noncurrent_versions text DEFAULT 'exclude'::text, delete_markers text DEFAULT 'exclude'::text, next_token_archived_at timestamp with time zone DEFAULT NULL::timestamp with time zone, next_token_version text DEFAULT ''::text) returns TABLE(name text, id uuid, metadata jsonb, updated_at timestamp with time zone, created_at timestamp with time zone, last_accessed_at timestamp with time zone, version text, archived_at timestamp with time zone, is_delete_marker boolean, is_versioned boolean) language plpgsql as $f$ begin return; end $f$;
create function storage."operation"() returns text language plpgsql as $f$ begin return null; end $f$;
create function storage."protect_bucket_control_columns"() returns trigger language plpgsql as $f$ begin return null; end $f$;
create function storage."protect_delete"() returns trigger language plpgsql as $f$ begin return null; end $f$;
create function storage."search"(prefix text, bucketname text, limits integer DEFAULT 100, levels integer DEFAULT 1, offsets integer DEFAULT 0, search text DEFAULT ''::text, sortcolumn text DEFAULT 'name'::text, sortorder text DEFAULT 'asc'::text, noncurrent_versions text DEFAULT 'exclude'::text, delete_markers text DEFAULT 'exclude'::text) returns TABLE(name text, id uuid, updated_at timestamp with time zone, created_at timestamp with time zone, last_accessed_at timestamp with time zone, metadata jsonb, version text, archived_at timestamp with time zone, is_delete_marker boolean, is_versioned boolean) language plpgsql as $f$ begin return; end $f$;
create function storage."search_by_timestamp"(p_prefix text, p_bucket_id text, p_limit integer, p_level integer, p_start_after text, p_sort_order text, p_sort_column text, p_sort_column_after text, noncurrent_versions text DEFAULT 'exclude'::text, delete_markers text DEFAULT 'exclude'::text, p_start_after_version text DEFAULT ''::text) returns TABLE(key text, name text, id uuid, updated_at timestamp with time zone, created_at timestamp with time zone, last_accessed_at timestamp with time zone, metadata jsonb, version text, archived_at timestamp with time zone, is_delete_marker boolean, is_versioned boolean) language plpgsql as $f$ begin return; end $f$;
create function storage."search_v2"(prefix text, bucket_name text, limits integer DEFAULT 100, levels integer DEFAULT 1, start_after text DEFAULT ''::text, sort_order text DEFAULT 'asc'::text, sort_column text DEFAULT 'name'::text, sort_column_after text DEFAULT ''::text, noncurrent_versions text DEFAULT 'exclude'::text, delete_markers text DEFAULT 'exclude'::text, start_after_archived_at timestamp with time zone DEFAULT NULL::timestamp with time zone, start_after_version text DEFAULT ''::text, start_after_is_continuation boolean DEFAULT false) returns TABLE(key text, name text, id uuid, updated_at timestamp with time zone, created_at timestamp with time zone, last_accessed_at timestamp with time zone, metadata jsonb, version text, archived_at timestamp with time zone, is_delete_marker boolean, is_versioned boolean) language plpgsql as $f$ begin return; end $f$;
create function storage."update_updated_at_column"() returns trigger language plpgsql as $f$ begin return null; end $f$;
CREATE OR REPLACE FUNCTION storage.enforce_bucket_lifecycle_service_role()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF current_user::text IS DISTINCT FROM TG_ARGV[0]
     AND (
       OLD.lifecycle_configuration IS DISTINCT FROM NEW.lifecycle_configuration
       OR OLD.lifecycle_configuration_generation IS DISTINCT FROM NEW.lifecycle_configuration_generation
     ) THEN
    -- AFTER runs only after caller RLS has accepted the proposed row. The API
    -- recognizes this specific error after rolling back its permission probe;
    -- direct non-service writes still fail and cannot persist the change.
    RAISE EXCEPTION 'bucket control columns may only be changed by the configured storage service role'
      USING ERRCODE = 'PST01',
            SCHEMA = TG_TABLE_SCHEMA,
            TABLE = TG_TABLE_NAME,
            CONSTRAINT = TG_NAME;
  END IF;

  RETURN NULL;
END;
$$;
CREATE OR REPLACE FUNCTION storage.foldername(name text)
    RETURNS text[]
    LANGUAGE plpgsql
    IMMUTABLE
AS $function$
DECLARE
    _parts text[];
BEGIN
    -- Split on "/" to get path segments
    SELECT string_to_array(name, '/') INTO _parts;
    -- Return everything except the last segment
    RETURN _parts[1 : array_length(_parts,1) - 1];
END
$function$;
CREATE OR REPLACE FUNCTION storage.filename(name text)
    RETURNS text
    LANGUAGE plpgsql
    IMMUTABLE
AS $function$
DECLARE
    _parts text[];
BEGIN
    SELECT string_to_array(name, '/') INTO _parts;
    RETURN _parts[array_length(_parts, 1)];
END
$function$;
CREATE OR REPLACE FUNCTION storage.extension(name text)
    RETURNS text
    LANGUAGE plpgsql
    IMMUTABLE
AS $function$
DECLARE
    _parts text[];
    _filename text;
BEGIN
    -- Split on "/" to get path segments
    SELECT string_to_array(name, '/') INTO _parts;
    -- Get the last path segment (the actual filename)
    SELECT _parts[array_length(_parts, 1)] INTO _filename;
    -- Extract extension: reverse, split on '.', then reverse again
    RETURN reverse(split_part(reverse(_filename), '.', 1));
END
$function$;
reset role;
