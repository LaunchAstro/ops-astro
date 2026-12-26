-- SPDX-License-Identifier: AGPL-3.0-only
-- A UTC timestamp ID (docs/local/DATA.md, "What the schema is").
--
-- 20261226030000 an uploaded reference is checked before anyone can open it (#4004).
--
-- Until now the application's role could write `ready` on a reference, by an
-- insert and by an update. Here the database holds the steps a reference may
-- take, and only the scan's own functions can take the one that opens a file.
--
--   * `client_references` gains `waiting` (whole, being checked) and `refused`
--     with its reason. `client_reference_guard` judges every insert, update of
--     the state, the upload and the scan's columns, and delete, by who makes it.
--   * `public.file_scans`: one row per checked reference, made by a trigger as
--     the reference becomes `waiting`, gone with the reference. The application
--     reads it, and stamps three times on it, the last of them once and at the
--     database's own time.
--   * `ops.claim_file_scan`, `ops.land_file_scan`, `ops.defer_file_scan` and
--     `ops.file_scanner_beat`: what a scanner on another machine may call, and
--     all it may do. It reads no table.
--   * `ops.file_uploads`: whether uploads are on, off until the database's
--     owner says otherwise by `ops.set_file_uploads`, which refuses `on` while
--     the scanner is not proven working.
--   * `ops.reopen_file_scan`: the owner's own step after files were restored.
--
-- Three roles, none with a login: `ops_astro_scan_path` owns the scanner's
-- functions, `ops_astro_reopen_path` owns the reopening, and `ops_astro_scanner`
-- is the group a scanner's login belongs to. Row security holds each of them:
-- a function sets the business it was called for, for its own time only.
--
-- It only adds: no stored row changes, and uploads stay off.

-- The roles are the cluster's, shared by every database on it: made with every
-- attribute said out loud, altered only when one made earlier differs.
do $$
declare
  wanted text;
begin
  foreach wanted in array
    array['ops_astro_scan_path', 'ops_astro_reopen_path', 'ops_astro_scanner'] loop
    begin
      execute format('create role %I nologin nosuperuser nocreatedb nocreaterole noreplication '
                     'nobypassrls', wanted);
    exception when duplicate_object or unique_violation then null;
    end;
    if exists (select 1 from pg_catalog.pg_roles where rolname = wanted
        and (rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolreplication
             or rolbypassrls)) then
      execute format('alter role %I nologin nosuperuser nocreatedb nocreaterole noreplication '
                     'nobypassrls', wanted);
    end if;
  end loop;
end $$;

-- None of the three holds another role, and nobody holds one of the two path
-- roles: a member could mark a file clean. Only the migrator's own membership
-- is left, and only while it can neither act as the role nor inherit its
-- rights. No API role belongs to the scanner's group, directly or through a
-- role between. The run stops rather than revoke what somebody else granted.
do $$
begin
  if exists (select from pg_catalog.pg_auth_members m
               join pg_catalog.pg_roles r on r.oid = m.member
              where r.rolname in ('ops_astro_scan_path', 'ops_astro_reopen_path',
                                  'ops_astro_scanner')) then
    raise exception 'a file scan role holds another role' using errcode = 'insufficient_privilege';
  end if;
  if exists (select from pg_catalog.pg_auth_members m
               join pg_catalog.pg_roles g on g.oid = m.roleid
               join pg_catalog.pg_roles r on r.oid = m.member
              where g.rolname in ('ops_astro_scan_path', 'ops_astro_reopen_path')
                and (r.rolname <> current_user or m.inherit_option or m.set_option)) then
    raise exception 'a role still holds a file scan path role'
      using errcode = 'insufficient_privilege';
  end if;
  if exists (select from pg_catalog.pg_roles a
              where a.rolname in ('anon', 'authenticated', 'service_role', 'ops_astro_app')
                and pg_catalog.pg_has_role(a.oid, 'ops_astro_scanner', 'member')) then
    raise exception 'an API role is a member of ops_astro_scanner'
      using errcode = 'insufficient_privilege';
  end if;
end $$;

revoke all on all tables in schema public
  from ops_astro_scan_path, ops_astro_reopen_path, ops_astro_scanner;
revoke all on all tables in schema ops
  from ops_astro_scan_path, ops_astro_reopen_path, ops_astro_scanner;

-- 1. The states of a reference.

alter table public.client_references
  add column refusal text,
  drop constraint client_references_status_check,
  drop constraint client_references_scan_state_check,
  add constraint client_references_status_check
    check (status in ('pending', 'waiting', 'ready', 'refused', 'removing')),
  add constraint client_references_refusal_check
    check (refusal in ('virus', 'unreadable', 'mismatch', 'missing')),
  add constraint client_references_scan_state_check check (
    (status = 'ready') = (scan_engine is not null)
    and (status = 'ready') = (scanned_at is not null)
    and (status = 'refused') = (refusal is not null)
  );

-- The application empties the reason as a removal begins; the guard below lets
-- it write nothing else there.
grant update (refusal) on public.client_references to ops_astro_app;

-- 2. The scan of a reference. Its size and digest are the reference's own, so
-- what is judged against them cannot be chosen by whoever asks for the scan.

create table public.file_scans (
  business_id uuid not null,
  id uuid not null default gen_random_uuid(),
  reference_id uuid not null,
  object_key text not null,
  bytes bigint not null check (bytes > 0),
  digest text not null check (digest ~ '^sha256:[0-9a-f]{64}$'),
  state text not null default 'waiting'
    check (state in ('waiting', 'claimed', 'clean', 'refused')),
  claim uuid,
  claimed_at timestamptz,
  -- When it is due: a deferred scan's next try, or the end of a claim's life.
  next_at timestamptz not null default clock_timestamp(),
  attempts integer not null default 0 check (attempts >= 0),
  -- How often the store said there is no such object.
  absences integer not null default 0 check (absences >= 0),
  refusal text check (refusal in ('virus', 'unreadable', 'mismatch', 'missing')),
  engine text,
  signatures_at timestamptz,
  seen_bytes bigint,
  seen_digest text,
  -- The store's own tag of the answer that was scanned, without its quotes.
  seen_tag text check (seen_tag ~ '^[A-Za-z0-9-]{1,128}$'),
  landed_at timestamptz,
  object_removed_at timestamptz,
  audited_at timestamptz,
  -- Since when the file is being checked: a note moves the reference's own time.
  waiting_since timestamptz not null default clock_timestamp(),
  -- When the store was first found to hold another object than the one scanned.
  -- Marked once, so its alert is raised once, however often the file is asked for.
  found_changed_at timestamptz,
  primary key (business_id, id),
  unique (business_id, reference_id),
  foreign key (business_id, business_id) references public.businesses (business_id, id),
  foreign key (business_id, reference_id)
    references public.client_references (business_id, id) on delete cascade,
  constraint file_scans_claim_check check (
    (state = 'claimed') = (claim is not null) and (state = 'claimed') = (claimed_at is not null)
  ),
  constraint file_scans_landed_check check (
    (state in ('clean', 'refused')) = (landed_at is not null)
    and (state = 'refused') = (refusal is not null)
  ),
  constraint file_scans_clean_is_the_declared_file check (
    state <> 'clean' or coalesce(
      seen_bytes = bytes and seen_digest = digest and seen_tag is not null
        and btrim(engine) <> '' and signatures_at is not null, false)
  )
);

create index file_scans_due_idx on public.file_scans (business_id, next_at)
  where state in ('waiting', 'claimed');

alter table public.file_scans enable row level security;
alter table public.file_scans force row level security;
create policy tenancy_file_scans on public.file_scans as restrictive for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));
create policy authority_file_scans on public.file_scans as permissive for all
  using (true) with check (true);

grant select on public.file_scans to ops_astro_app;
grant update (object_removed_at, audited_at, found_changed_at) on public.file_scans
  to ops_astro_app;

-- 3. The scanner's health and the switch: one row each, for the installation.

create table ops.file_scanner (
  singleton boolean primary key default true check (singleton),
  seen_at timestamptz,
  engine text,
  signatures_at timestamptz,
  self_test_at timestamptz,
  self_test_good boolean,
  -- When the operator was last told that the scanner is silent, and that its
  -- signatures are old. The application's to write; a heartbeat leaves both.
  silence_told_at timestamptz,
  signatures_told_at timestamptz,
  check ((self_test_at is null) = (self_test_good is null))
);
insert into ops.file_scanner (singleton) values (true);

create table ops.file_uploads (
  singleton boolean primary key default true check (singleton),
  uploads_on boolean not null default false,
  changed_by text check (btrim(changed_by) <> ''),
  changed_at timestamptz,
  -- What the operator read by hand at the store: where the bucket is, and its rule for
  -- uploads that were never finished.
  bucket_answer text check (btrim(bucket_answer) <> ''),
  check ((changed_by is null) = (changed_at is null)),
  check (uploads_on = (bucket_answer is not null)),
  check (not uploads_on or changed_by is not null)
);
insert into ops.file_uploads (singleton) values (true);

-- 4. Each reopening's receipt: who, when, why, and the verdict that stood
-- before. It outlives the reference, so nothing here names a file or a client.

create table ops.file_scan_reopenings (
  business_id uuid not null,
  id uuid not null default gen_random_uuid(),
  reference_id uuid not null,
  scan_id uuid not null,
  reopened_by text not null default session_user,
  reopened_at timestamptz not null default clock_timestamp(),
  reason text not null check (btrim(reason) <> ''),
  was_state text not null check (was_state in ('clean', 'refused')),
  was_refusal text check (was_refusal in ('virus', 'unreadable', 'mismatch', 'missing')),
  was_engine text,
  was_signatures_at timestamptz,
  was_seen_bytes bigint,
  was_seen_digest text,
  was_seen_tag text,
  was_landed_at timestamptz not null,
  -- When that verdict's own audit entry was written; empty while it is still owed.
  was_audited_at timestamptz,
  -- When this reopening's audit entry was written; empty while it is owed.
  audited_at timestamptz,
  primary key (business_id, id),
  foreign key (business_id, business_id) references public.businesses (business_id, id)
);
alter table ops.file_scan_reopenings enable row level security;
alter table ops.file_scan_reopenings force row level security;
create policy tenancy_file_scan_reopenings on ops.file_scan_reopenings as restrictive for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));
create policy authority_file_scan_reopenings on ops.file_scan_reopenings as permissive for all
  using (true) with check (true);

grant select on ops.file_scanner, ops.file_uploads, ops.file_scan_reopenings to ops_astro_app;
grant update (was_audited_at, audited_at) on ops.file_scan_reopenings to ops_astro_app;
grant update (silence_told_at, signatures_told_at) on ops.file_scanner to ops_astro_app;

-- 5. The guard. It runs as whoever makes the change, never as its owner, and
-- has no way past it: `current_user` is the login's own name for the
-- application and the mail worker, so the two path roles and the table's owner
-- are named and everybody else is judged as the application.
--
-- It speaks of the state, the upload and the scan's columns, and holds the
-- declared size, digest and key fixed for everyone. Notes stay the
-- application's to change.

create function public.client_reference_guard() returns trigger
  language plpgsql
  set search_path = pg_catalog, pg_temp
as $$
declare
  who constant text := case
    when current_user = 'ops_astro_scan_path' then 'scan'
    when current_user = 'ops_astro_reopen_path' then 'reopen'
    when current_user = (select pg_get_userbyid(c.relowner) from pg_class c where c.oid = tg_relid)
      then 'owner'
    else 'application'
  end;
  bare boolean;
  same_upload boolean;
  allowed boolean := false;
begin
  if tg_op = 'INSERT' then
    allowed := who = 'application' and new.status = 'pending' and new.upload_id is null
      and new.refusal is null and new.scan_engine is null and new.scanned_at is null;
  elsif tg_op = 'DELETE' then
    allowed := who in ('application', 'owner') and old.status = 'removing';
  elsif (new.declared_bytes, new.declared_digest, new.object_key)
        is not distinct from (old.declared_bytes, old.declared_digest, old.object_key) then
    bare := new.refusal is null and new.scan_engine is null and new.scanned_at is null;
    same_upload := new.upload_id is not distinct from old.upload_id;
    if (new.status, new.upload_id, new.refusal, new.scan_engine, new.scanned_at)
       is not distinct from
       (old.status, old.upload_id, old.refusal, old.scan_engine, old.scanned_at) then
      allowed := true;
    elsif who = 'application' then
      allowed := bare and (
        (old.status = 'pending' and new.status = 'pending' and old.upload_id is null)
        or (old.status = 'pending' and new.status = 'waiting' and same_upload)
        or (new.status = 'removing' and same_upload));
    elsif who = 'owner' then
      allowed := bare and new.status = 'removing' and same_upload;
    elsif who = 'scan' then
      allowed := old.status = 'waiting' and same_upload and (
        (new.status = 'ready' and new.refusal is null and new.scan_engine is not null
          and new.scanned_at is not null)
        or (new.status = 'refused' and new.refusal is not null and new.scan_engine is null
          and new.scanned_at is null));
    elsif who = 'reopen' then
      allowed := bare and new.status = 'waiting' and same_upload
        and (old.status = 'ready' or (old.status = 'refused' and old.refusal = 'missing'));
    end if;
  end if;
  if not allowed then
    raise exception 'client_references: this step is not open to whoever asks for it'
      using errcode = 'check_violation';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;
revoke all on function public.client_reference_guard() from public;
create trigger client_reference_guard before insert or update or delete
  on public.client_references
  for each row execute function public.client_reference_guard();

-- 6. A scan row for every reference that becomes whole, so none is forgotten.
-- It takes each value from the reference, and runs as the scan path, so the
-- application needs no insert of its own.

create function public.file_scan_made() returns trigger
  language plpgsql
  security definer
  set search_path = pg_catalog, pg_temp
as $$
begin
  insert into public.file_scans (business_id, reference_id, object_key, bytes, digest)
  values (new.business_id, new.id, new.object_key, new.declared_bytes, new.declared_digest);
  return null;
end;
$$;
revoke all on function public.file_scan_made() from public;
create trigger file_scan_made after update of status on public.client_references
  for each row when (old.status = 'pending' and new.status = 'waiting')
  execute function public.file_scan_made();

-- The mark that a file was found changed is made once, at this database's own
-- time whatever is sent, and stands until a reopening empties it. It says no
-- more than that the operator was told: no download, verdict or limit reads it.
-- Like the guard, this runs as whoever makes the change.

create function public.file_scan_found_changed() returns trigger
  language plpgsql
  set search_path = pg_catalog, pg_temp
as $$
begin
  if new.found_changed_at is null and current_user = 'ops_astro_reopen_path' then
    return new;
  end if;
  if old.found_changed_at is not null then
    raise exception 'file_scans: this mark is made once'
      using errcode = 'check_violation';
  end if;
  new.found_changed_at := clock_timestamp();
  return new;
end;
$$;
revoke all on function public.file_scan_found_changed() from public;
create trigger file_scan_found_changed before update on public.file_scans
  for each row when (old.found_changed_at is distinct from new.found_changed_at)
  execute function public.file_scan_found_changed();

-- 7. The scanner's four functions. Each sets the business it is called for,
-- so row security judges its every statement, and puts back what stood before.
-- Times are the database's own: nothing here believes the scanner's clock.

-- The oldest scan that is due in this business, under a fresh claim, or none.
-- A claim lapses after ten minutes, and the scan is then due again.
create function ops.claim_file_scan(business uuid)
  returns table (scan uuid, claim uuid, object_key text, bytes bigint, digest text)
  language plpgsql
  security definer
  set search_path = pg_catalog, pg_temp
as $$
declare
  was constant text := current_setting('app.business_id', true);
begin
  perform set_config('app.business_id', coalesce(claim_file_scan.business::text, ''), true);
  return query
    update public.file_scans s
       set state = 'claimed', claim = gen_random_uuid(), claimed_at = clock_timestamp(),
           next_at = clock_timestamp() + interval '10 minutes', attempts = s.attempts + 1
     where s.business_id = claim_file_scan.business
       and s.id = (select d.id from public.file_scans d
                    where d.business_id = claim_file_scan.business
                      and d.state in ('waiting', 'claimed') and d.next_at <= clock_timestamp()
                      and exists (select from public.client_references r
                                   where r.business_id = d.business_id and r.id = d.reference_id
                                     and r.status = 'waiting')
                    order by d.next_at, d.id
                    limit 1
                      for update of d skip locked)
    returning s.id, s.claim, s.object_key, s.bytes, s.digest;
  perform set_config('app.business_id', coalesce(was, ''), true);
end;
$$;

-- One verdict, once, under the live claim, while the reference is waiting.
-- `clean` needs the very bytes that were declared, on the reference and on the
-- scan alike, the store's tag of the answer that was scanned, and signatures
-- under 48 hours old and not from the future, all judged here and by this
-- clock. A refusal is one of the scanner's three words, the same on both rows.
-- True when this call landed it; false changes nothing.
create function ops.land_file_scan(
  business uuid,
  scan uuid,
  claim uuid,
  verdict text,
  reason text,
  seen_bytes bigint,
  seen_digest text,
  seen_tag text,
  engine text,
  signatures_at timestamptz
) returns boolean
  language plpgsql
  security definer
  set search_path = pg_catalog, pg_temp
as $$
declare
  was constant text := current_setting('app.business_id', true);
  reference uuid;
  file record;
  held record;
  landed boolean := false;
begin
  perform set_config('app.business_id', coalesce(land_file_scan.business::text, ''), true);
  <<work>>
  begin
    select s.reference_id into reference from public.file_scans s
     where s.business_id = land_file_scan.business and s.id = land_file_scan.scan;
    exit work when not found;
    -- An imported file's copy row first, then the reference, then its scan: an
    -- import holds the copy row while it asks for the reference, and the trigger
    -- that stamps the copy below would otherwise ask for them the other way
    -- round. Neither the client nor the business is ever waited for here.
    perform from public.client_reference_copies c
     where c.business_id = land_file_scan.business and c.reference_id = reference
       for update;
    select r.id, r.status, r.declared_bytes, r.declared_digest into file
      from public.client_references r
     where r.business_id = land_file_scan.business and r.id = reference
       for update;
    exit work when not found or file.status <> 'waiting';
    select s.bytes, s.digest into held
      from public.file_scans s
     where s.business_id = land_file_scan.business and s.id = land_file_scan.scan
       and s.state = 'claimed' and s.claim = land_file_scan.claim
       and s.next_at > clock_timestamp()
       for update;
    exit work when not found
      or land_file_scan.seen_tag !~ '^[A-Za-z0-9-]{1,128}$';
    if land_file_scan.verdict = 'clean' then
      exit work when (land_file_scan.reason is null
        and land_file_scan.seen_bytes = file.declared_bytes
        and land_file_scan.seen_bytes = held.bytes
        and land_file_scan.seen_digest = file.declared_digest
        and land_file_scan.seen_digest = held.digest
        and land_file_scan.seen_tag is not null
        and btrim(land_file_scan.engine) <> ''
        and land_file_scan.signatures_at > clock_timestamp() - interval '48 hours'
        and land_file_scan.signatures_at <= clock_timestamp()) is not true;
      update public.client_references r
         set status = 'ready', scan_engine = land_file_scan.engine,
             scanned_at = clock_timestamp(), updated_at = clock_timestamp()
       where r.business_id = land_file_scan.business and r.id = file.id;
    elsif land_file_scan.verdict = 'refused' then
      exit work when (land_file_scan.reason in ('virus', 'unreadable', 'mismatch')) is not true;
      update public.client_references r
         set status = 'refused', refusal = land_file_scan.reason, updated_at = clock_timestamp()
       where r.business_id = land_file_scan.business and r.id = file.id;
    else
      exit work;
    end if;
    update public.file_scans s
       set state = land_file_scan.verdict, claim = null, claimed_at = null,
           refusal = land_file_scan.reason, engine = land_file_scan.engine,
           signatures_at = land_file_scan.signatures_at, seen_bytes = land_file_scan.seen_bytes,
           seen_digest = land_file_scan.seen_digest, seen_tag = land_file_scan.seen_tag,
           landed_at = clock_timestamp()
     where s.business_id = land_file_scan.business and s.id = land_file_scan.scan;
    landed := true;
  end;
  perform set_config('app.business_id', coalesce(was, ''), true);
  return landed;
end;
$$;

-- The scan could not be made: tried again after 1, 5 and 15 minutes, then every
-- hour, for as long as it takes. It is never clean by this. The reason is one of
-- five words, and any other changes nothing. Only `absent`, the store's word
-- that there is no such object, ends: the fifth time since the scan was made or
-- opened again, the reference is refused as missing. True when the live claim
-- was given up by this call.
create function ops.defer_file_scan(business uuid, scan uuid, claim uuid, reason text)
  returns boolean
  language plpgsql
  security definer
  set search_path = pg_catalog, pg_temp
as $$
declare
  was constant text := current_setting('app.business_id', true);
  file record;
  held record;
  gone integer;
  deferred boolean := false;
begin
  perform set_config('app.business_id', coalesce(defer_file_scan.business::text, ''), true);
  <<work>>
  begin
    exit work when (defer_file_scan.reason in
      ('absent', 'time_out', 'link_lost', 'engine_gone', 'other')) is not true;
    select r.id, r.status into file
      from public.client_references r
     where r.business_id = defer_file_scan.business
       and r.id = (select s.reference_id from public.file_scans s
                    where s.business_id = defer_file_scan.business and s.id = defer_file_scan.scan)
       for update;
    exit work when not found or file.status <> 'waiting';
    select s.attempts, s.absences into held
      from public.file_scans s
     where s.business_id = defer_file_scan.business and s.id = defer_file_scan.scan
       and s.state = 'claimed' and s.claim = defer_file_scan.claim
       and s.next_at > clock_timestamp()
       for update;
    exit work when not found;
    gone := held.absences + case when defer_file_scan.reason = 'absent' then 1 else 0 end;
    if gone >= 5 then
      update public.client_references r
         set status = 'refused', refusal = 'missing', updated_at = clock_timestamp()
       where r.business_id = defer_file_scan.business and r.id = file.id;
      update public.file_scans s
         set state = 'refused', refusal = 'missing', claim = null, claimed_at = null,
             absences = gone, landed_at = clock_timestamp()
       where s.business_id = defer_file_scan.business and s.id = defer_file_scan.scan;
    else
      update public.file_scans s
         set state = 'waiting', claim = null, claimed_at = null, absences = gone,
             next_at = clock_timestamp() + case held.attempts
               when 1 then interval '1 minute'
               when 2 then interval '5 minutes'
               when 3 then interval '15 minutes'
               else interval '60 minutes'
             end
       where s.business_id = defer_file_scan.business and s.id = defer_file_scan.scan;
    end if;
    deferred := true;
  end;
  perform set_config('app.business_id', coalesce(was, ''), true);
  return deferred;
end;
$$;

-- The heartbeat. `self_test` is the answer of a self-test made since the last
-- beat, or null when none was. False when no engine is named: nothing is kept.
create function ops.file_scanner_beat(engine text, signatures_at timestamptz, self_test boolean)
  returns boolean
  language plpgsql
  security definer
  set search_path = pg_catalog, pg_temp
as $$
begin
  if coalesce(btrim(file_scanner_beat.engine), '') = '' then
    return false;
  end if;
  update ops.file_scanner
     set seen_at = clock_timestamp(), engine = file_scanner_beat.engine,
         signatures_at = file_scanner_beat.signatures_at;
  if file_scanner_beat.self_test is not null then
    update ops.file_scanner
       set self_test_at = clock_timestamp(), self_test_good = file_scanner_beat.self_test;
  end if;
  return true;
end;
$$;

-- 8. The switch. No role may call it, so the database's owner alone can. `on`
-- is refused while the scanner is not proven working; `off` always works. A
-- call naming nothing, or nobody, changes nothing and answers null.
create function ops.set_file_uploads(turn_on boolean, by_whom text, bucket_answer text)
  returns boolean
  language plpgsql
  set search_path = pg_catalog, pg_temp
as $$
declare
  scanner record;
begin
  if set_file_uploads.turn_on is null or coalesce(btrim(set_file_uploads.by_whom), '') = '' then
    return null;
  end if;
  if set_file_uploads.turn_on then
    select * into strict scanner from ops.file_scanner;
    if (scanner.seen_at > clock_timestamp() - interval '10 minutes') is not true then
      raise exception 'uploads stay off: the scanner was not seen in the last 10 minutes'
        using errcode = 'object_not_in_prerequisite_state';
    end if;
    if (scanner.signatures_at > clock_timestamp() - interval '48 hours'
        and scanner.signatures_at <= clock_timestamp()) is not true then
      raise exception 'uploads stay off: the scanner''s signatures are not of the last 48 hours'
        using errcode = 'object_not_in_prerequisite_state';
    end if;
    if (scanner.self_test_good
        and scanner.self_test_at > clock_timestamp() - interval '2 hours') is not true then
      raise exception 'uploads stay off: the scanner has no good self-test in the last 2 hours'
        using errcode = 'object_not_in_prerequisite_state';
    end if;
    if coalesce(btrim(set_file_uploads.bucket_answer), '') = '' then
      raise exception 'uploads stay off: nobody said what the store''s own settings are'
        using errcode = 'object_not_in_prerequisite_state';
    end if;
  end if;
  update ops.file_uploads
     set uploads_on = set_file_uploads.turn_on, changed_by = set_file_uploads.by_whom,
         changed_at = clock_timestamp(),
         bucket_answer = case when set_file_uploads.turn_on then set_file_uploads.bucket_answer end;
  return set_file_uploads.turn_on;
end;
$$;

-- 9. A file that was put back from a copy is checked again. `reopened`, or
-- `waiting` when it is being checked anyway. A file that was judged a virus,
-- unreadable or another file than declared never gets a second way in, nor one
-- that was never whole or is being removed. It gives nobody a file: until the
-- new scan lands there is no download. A null argument changes nothing.
create function ops.reopen_file_scan(business uuid, reference uuid, reason text)
  returns text
  language plpgsql
  security definer
  set search_path = pg_catalog, pg_temp
as $$
declare
  was constant text := current_setting('app.business_id', true);
  file record;
  held record;
  answer text;
begin
  if reopen_file_scan.business is null or reopen_file_scan.reference is null
     or coalesce(btrim(reopen_file_scan.reason), '') = '' then
    return null;
  end if;
  perform set_config('app.business_id', reopen_file_scan.business::text, true);
  select r.status, r.refusal into file
    from public.client_references r
   where r.business_id = reopen_file_scan.business and r.id = reopen_file_scan.reference
     for update;
  if not found then
    raise exception 'file scans: there is no such reference in this business'
      using errcode = 'no_data_found';
  end if;
  if file.status = 'waiting' then
    answer := 'waiting';
  elsif file.status = 'ready' or (file.status = 'refused' and file.refusal = 'missing') then
    select s.* into strict held
      from public.file_scans s
     where s.business_id = reopen_file_scan.business
       and s.reference_id = reopen_file_scan.reference
       for update;
    insert into ops.file_scan_reopenings
      (business_id, reference_id, scan_id, reason, was_state, was_refusal, was_engine,
       was_signatures_at, was_seen_bytes, was_seen_digest, was_seen_tag, was_landed_at,
       was_audited_at)
    values (reopen_file_scan.business, reopen_file_scan.reference, held.id,
            reopen_file_scan.reason, held.state, held.refusal, held.engine, held.signatures_at,
            held.seen_bytes, held.seen_digest, held.seen_tag, held.landed_at, held.audited_at);
    update public.file_scans s
       set state = 'waiting', claim = null, claimed_at = null, next_at = clock_timestamp(),
           attempts = 0, absences = 0, refusal = null, engine = null, signatures_at = null,
           seen_bytes = null, seen_digest = null, seen_tag = null, landed_at = null,
           object_removed_at = null, audited_at = null, found_changed_at = null,
           waiting_since = clock_timestamp()
     where s.business_id = reopen_file_scan.business and s.id = held.id;
    update public.client_references r
       set status = 'waiting', refusal = null, scan_engine = null, scanned_at = null
     where r.business_id = reopen_file_scan.business and r.id = reopen_file_scan.reference;
    answer := 'reopened';
  else
    raise exception 'file scans: a file that is % is not checked again',
      concat_ws(', ', file.status, file.refusal)
      using errcode = 'object_not_in_prerequisite_state';
  end if;
  perform set_config('app.business_id', coalesce(was, ''), true);
  return answer;
end;
$$;

-- 10. The API's outbox takes five more signals. `stored-file-changed`: a checked
-- file was asked for and the store held another object, so no link was signed.
-- `stored-file-stuck`: a refused file's object, or a file being removed, is
-- still at the store after a day. `stored-file-waiting`: a file has waited over
-- an hour for its check. `file-scanner-silent`: the scanner was not seen for a
-- quarter of an hour. `file-scanner-signatures-old`: its signatures are over a
-- day old. Each is its kind alone and names no file, client or person.
-- `password-refused` is 20261223070000's, which sorts before this one; every
-- other kind and column is as it was.

alter table ops.api_events drop constraint api_events_kind_check;
alter table ops.api_events add constraint api_events_kind_check check (kind in ('error',
  'sign-in-failed', 'authority-changed', 'secret-scan-failed', 'cross-scope-refusal',
  'webhook-signature-failed', 'export', 'login-in-two-businesses',
  'renewal-cookie-replayed', 'password-refused', 'stored-file-changed',
  'stored-file-stuck', 'stored-file-waiting', 'file-scanner-silent',
  'file-scanner-signatures-old')) not valid;
alter table ops.api_events validate constraint api_events_kind_check;

-- 11. What each role may touch, and nothing more.

grant usage on schema public, ops to ops_astro_scan_path, ops_astro_reopen_path;
grant execute on function public.app_business_id() to ops_astro_scan_path, ops_astro_reopen_path;

grant select on public.client_references to ops_astro_scan_path;
grant update (status, refusal, scan_engine, scanned_at, updated_at)
  on public.client_references to ops_astro_scan_path;
grant select, insert, update on public.file_scans to ops_astro_scan_path;
grant update on ops.file_scanner to ops_astro_scan_path;
-- `reference_copy_completed` (20261215002538) stamps an imported file as it
-- becomes ready, with the rights of whoever made it so.
grant select (business_id, client_id, reference_id, copied_at), update (copied_at)
  on public.client_reference_copies to ops_astro_scan_path;

grant select (business_id, id, status, refusal, scan_engine, scanned_at)
  on public.client_references to ops_astro_reopen_path;
grant update (status, refusal, scan_engine, scanned_at)
  on public.client_references to ops_astro_reopen_path;
grant select on public.file_scans to ops_astro_reopen_path;
grant update (state, claim, claimed_at, next_at, attempts, absences, refusal, engine,
              signatures_at, seen_bytes, seen_digest, seen_tag, landed_at, object_removed_at,
              audited_at, waiting_since, found_changed_at)
  on public.file_scans to ops_astro_reopen_path;
grant insert on ops.file_scan_reopenings to ops_astro_reopen_path;

grant usage on schema ops to ops_astro_scanner;

-- Every grant and revoke on the functions is made while the migrator owns them:
-- a migrating login that is no superuser may not make one after the owner takes
-- them. The ownership change carries each over.
revoke all on function ops.claim_file_scan(uuid) from public;
revoke all on function ops.land_file_scan(uuid, uuid, uuid, text, text, bigint, text, text, text,
  timestamptz) from public;
revoke all on function ops.defer_file_scan(uuid, uuid, uuid, text) from public;
revoke all on function ops.file_scanner_beat(text, timestamptz, boolean) from public;
revoke all on function ops.set_file_uploads(boolean, text, text) from public;
revoke all on function ops.reopen_file_scan(uuid, uuid, text) from public;
grant execute on function ops.claim_file_scan(uuid) to ops_astro_scanner;
grant execute on function ops.land_file_scan(uuid, uuid, uuid, text, text, bigint, text, text,
  text, timestamptz) to ops_astro_scanner;
grant execute on function ops.defer_file_scan(uuid, uuid, uuid, text) to ops_astro_scanner;
grant execute on function ops.file_scanner_beat(text, timestamptz, boolean) to ops_astro_scanner;

comment on role ops_astro_scan_path is
  'Owns the file scanner''s functions and the trigger that makes a scan. Moves a waiting '
  'reference to ready or refused under row security; no login, no member, no membership.';
comment on role ops_astro_reopen_path is
  'Owns ops.reopen_file_scan, the step by which a restored file is checked again. No login, no '
  'member, no membership.';
comment on role ops_astro_scanner is
  'The file scanner''s group. Calls four functions in ops; reads and writes no table, and has no '
  'login of its own.';
comment on table ops.file_scanner is
  'One row: when the file scanner was last seen, its engine, its signatures and its last self-test.';
comment on table ops.file_uploads is
  'One row: whether uploads are on, who said so and when. Changed by ops.set_file_uploads alone.';
comment on table ops.file_scan_reopenings is
  'One row per restored file that was checked again, with the verdict that stood before.';
comment on function ops.set_file_uploads(boolean, text, text) is
  'Turns uploads on or off. Granted to no role, so only the database''s owner calls it.';

-- The path roles take their functions. A migrating login that is not a
-- superuser needs to be able to act as the new owner, and the owner needs CREATE
-- on the schema for the change, so both are held for these statements only.
--
-- The reopening is the database owner's to call, by name: hosted, the owner is no
-- superuser. The new owner grants it, once it is one: a grant made to the old
-- owner before the change would pass to the new one with the function.
do $$
declare
  acting constant text := current_setting('role');
  migrator constant text := current_user;
  superuser constant boolean :=
    (select rolsuper from pg_catalog.pg_roles where rolname = current_user);
begin
  if not superuser then
    execute format('grant ops_astro_scan_path to %I with set true, inherit false', migrator);
    execute format('grant ops_astro_reopen_path to %I with set true, inherit false', migrator);
  end if;
  grant create on schema public, ops to ops_astro_scan_path;
  grant create on schema ops to ops_astro_reopen_path;
  alter function public.file_scan_made() owner to ops_astro_scan_path;
  alter function ops.claim_file_scan(uuid) owner to ops_astro_scan_path;
  alter function ops.land_file_scan(uuid, uuid, uuid, text, text, bigint, text, text, text,
    timestamptz) owner to ops_astro_scan_path;
  alter function ops.defer_file_scan(uuid, uuid, uuid, text) owner to ops_astro_scan_path;
  alter function ops.file_scanner_beat(text, timestamptz, boolean) owner to ops_astro_scan_path;
  alter function ops.reopen_file_scan(uuid, uuid, text) owner to ops_astro_reopen_path;
  set local role ops_astro_reopen_path;
  execute format('grant execute on function ops.reopen_file_scan(uuid, uuid, text) to %I',
                 migrator);
  perform set_config('role', acting, true);
  revoke create on schema public, ops from ops_astro_scan_path;
  revoke create on schema ops from ops_astro_reopen_path;
  if not superuser then
    execute format('revoke ops_astro_scan_path from %I granted by %I', migrator, migrator);
    execute format('revoke ops_astro_reopen_path from %I granted by %I', migrator, migrator);
  end if;
end $$;

-- The run stops if anyone can still act as a path role.
do $$
begin
  if exists (select from pg_catalog.pg_auth_members m
               join pg_catalog.pg_roles g on g.oid = m.roleid
              where g.rolname in ('ops_astro_scan_path', 'ops_astro_reopen_path')
                and (m.inherit_option or m.set_option)) then
    raise exception 'a role can still act as a file scan path role'
      using errcode = 'insufficient_privilege';
  end if;
end $$;
