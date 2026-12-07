-- SPDX-License-Identifier: AGPL-3.0-only
--
-- Live updates on the hosted site (#1277, designs/live-board-updates.md).
--
-- Where Realtime is installed, the database tells pages that something
-- changed by a database broadcast on private topics, `live:<business>:...`,
-- named by ids alone. A broadcast says only that the topic moved: its payload
-- is `{"r": <one random id per transaction>}`, and the page re-reads through
-- the API. `realtime.send` writes inside the writing transaction and Realtime
-- delivers from the write-ahead log, so nothing is heard before commit and
-- nothing for a write rolled back. Each topic and event is sent once per
-- transaction.
--
-- Topics, and what sends to them:
-- * `board`, `party:<client>`, `map:<map>`, `task:<task>`: a task's change,
--   at commit, from `live_changes` (written once per subject per transaction),
--   to the scopes it holds then; a client or map it left in the transaction
--   is told as it leaves. A map's own record tells its map topic.
-- * `conversation:<id>`: a conversation's change, at commit.
-- * `person:<id>`: `inbox` (that person's inbox), `joined` (that person became
--   a member of a conversation, at commit), `access` (a row that person's
--   access is read from changed: mint again).
-- * `settings`: the priority stages moved.
--
-- "At commit" is a deferred constraint trigger: it runs when the transaction
-- commits, or at `set constraints all immediate`, which only the deadline's
-- last statement before COMMIT sends (`checkDeferred`), after every write.
-- A sign-in ending (`ops.ended_provider_sessions`, `ops.ended_subject_sessions`)
-- names no person to tell: the API refuses that session's next mint, and its
-- token expires within five minutes.
--
-- Who may hear: a token the API minted (#1277 PR 2) for one business, listing
-- its topics, by the receive policy below. Every trigger function here runs as
-- its owner, and nothing else may call the emitter, so no signed-in role can
-- publish. Where Realtime is absent (plain Postgres, the self-hosted server),
-- every function returns at once and `pg_notify` carries the stream as before.

create function public.ops_live_emit(topic text, event text)
  returns void
  language plpgsql
  security definer
  set search_path = pg_catalog, public
as $$
declare
  key text := event || ' ' || topic;
  sent text := coalesce(current_setting('ops.live_sent', true), '');
  revision text := nullif(current_setting('ops.live_revision', true), '');
begin
  if to_regnamespace('realtime') is null then
    return;
  end if;
  -- Kept for the transaction; a savepoint rolled back restores it with its messages.
  if position(E'\n' || key || E'\n' in sent) > 0 then
    return;
  end if;
  if revision is null then
    revision := gen_random_uuid()::text;
    perform set_config('ops.live_revision', revision, true);
  end if;
  perform set_config('ops.live_sent', coalesce(nullif(sent, ''), E'\n') || key || E'\n', true);
  perform realtime.send(jsonb_build_object('r', revision), event, topic, true);
end;
$$;

-- A task's scopes at commit, and a conversation's topic.
create function public.live_changes_emit()
  returns trigger
  language plpgsql
  security definer
  set search_path = pg_catalog, public
as $$
declare
  prefix text := 'live:' || new.business_id::text || ':';
  task record;
begin
  if to_regnamespace('realtime') is null then
    return null;
  end if;
  if new.subject_kind = 'conversation' then
    perform ops_live_emit(prefix || 'conversation:' || new.subject_id::text, 'changed');
    return null;
  end if;
  perform ops_live_emit(prefix || 'board', 'changed');
  perform ops_live_emit(prefix || 'task:' || new.subject_id::text, 'changed');
  select r.uuid_7 as client, r.uuid_4 as map,
         coalesce(r.data ->> 'type', 'task') = 'map' as is_map,
         coalesce(r.data ->> 'type', 'task') <> 'map'
           and exists (select 1 from public.records mp
                        where mp.business_id = r.business_id and mp.id = r.uuid_4
                          and mp.record_type_id = r.record_type_id
                          and mp.data ->> 'type' = 'map') as ticket
    into task
    from public.records r
   where r.business_id = new.business_id and r.id = new.subject_id;
  if not found then
    return null;
  end if;
  if task.client is not null then
    perform ops_live_emit(prefix || 'party:' || task.client::text, 'changed');
  end if;
  if task.ticket then
    perform ops_live_emit(prefix || 'map:' || task.map::text, 'changed');
  end if;
  if task.is_map then
    perform ops_live_emit(prefix || 'map:' || new.subject_id::text, 'changed');
  end if;
  return null;
end;
$$;

create constraint trigger live_changes_realtime
  after insert or update on public.live_changes
  deferrable initially deferred
  for each row execute function public.live_changes_emit();

-- A task leaving a client or a map, or a map ceasing to be one: those readers re-read now.
create function public.live_scope_left()
  returns trigger
  language plpgsql
  security definer
  set search_path = pg_catalog, public
as $$
declare
  prefix text := 'live:' || old.business_id::text || ':';
begin
  if to_regnamespace('realtime') is null
     or not exists (select 1 from public.record_types t
                     where t.business_id = old.business_id and t.id = old.record_type_id
                       and t.key = 'task') then
    return null;
  end if;
  if old.uuid_7 is not null and old.uuid_7 is distinct from new.uuid_7 then
    perform ops_live_emit(prefix || 'party:' || old.uuid_7::text, 'changed');
  end if;
  if old.uuid_4 is not null and old.uuid_4 is distinct from new.uuid_4 then
    perform ops_live_emit(prefix || 'map:' || old.uuid_4::text, 'changed');
  end if;
  if old.data ->> 'type' = 'map' and new.data ->> 'type' is distinct from 'map' then
    perform ops_live_emit(prefix || 'map:' || old.id::text, 'changed');
  end if;
  return null;
end;
$$;

create trigger records_live_scope_left
  after update on public.records
  for each row
  when (old.uuid_7 is distinct from new.uuid_7 or old.uuid_4 is distinct from new.uuid_4
        or old.data ->> 'type' is distinct from new.data ->> 'type')
  execute function public.live_scope_left();

-- A person made a member of a conversation, told at commit so its first message is there.
create function public.live_conversation_joined()
  returns trigger
  language plpgsql
  security definer
  set search_path = pg_catalog, public
as $$
begin
  if to_regnamespace('realtime') is not null and new.left_at is null then
    perform ops_live_emit('live:' || new.business_id::text || ':person:' || new.person_id::text,
                          'joined');
  end if;
  return null;
end;
$$;

create constraint trigger team_conversation_members_live_joined
  after insert on public.team_conversation_members
  deferrable initially deferred
  for each row execute function public.live_conversation_joined();

create constraint trigger team_conversation_members_live_rejoined
  after update on public.team_conversation_members
  deferrable initially deferred
  for each row
  when (old.left_at is distinct from new.left_at or old.joined_at is distinct from new.joined_at)
  execute function public.live_conversation_joined();

-- An inbox moving, to each recipient once.
create function public.live_inbox_emit()
  returns trigger
  language plpgsql
  security definer
  set search_path = pg_catalog, public
as $$
begin
  if to_regnamespace('realtime') is not null then
    perform ops_live_emit(topic, 'inbox')
       from (select distinct 'live:' || changed.business_id::text || ':person:'
                    || changed.recipient_person_id::text as topic
               from changed) as topics;
  end if;
  return null;
end;
$$;

create trigger inbox_items_live_realtime_insert after insert on public.inbox_items
  referencing new table as changed
  for each statement execute function public.live_inbox_emit();

create trigger inbox_items_live_realtime_update after update on public.inbox_items
  referencing new table as changed
  for each statement execute function public.live_inbox_emit();

-- The priority stages moving: every rank may move.
create function public.live_settings_emit()
  returns trigger
  language plpgsql
  security definer
  set search_path = pg_catalog, public
as $$
begin
  if to_regnamespace('realtime') is not null then
    perform ops_live_emit('live:' || new.business_id::text || ':settings', 'changed');
  end if;
  return null;
end;
$$;

create trigger business_settings_priority_live_realtime
  after update on public.business_settings
  for each row
  when (new.key = 'priority_stages' and old.revision is distinct from new.revision)
  execute function public.live_settings_emit();

-- A row someone's access is read from changing: that person mints again. Each
-- store names its person directly, or through the acting identity it names; a
-- grant also tells everyone holding a grant delegated from it. A group grant
-- reaches no one's reads (`recipientSubjects`), so it tells no one.
create function public.live_access_emit()
  returns trigger
  language plpgsql
  security definer
  set search_path = pg_catalog, public
as $$
declare
  changed jsonb[] := array_remove(array[
    case when tg_op <> 'INSERT' then to_jsonb(old) end,
    case when tg_op <> 'DELETE' then to_jsonb(new) end], null);
  item jsonb;
  business uuid;
begin
  if to_regnamespace('realtime') is null then
    return null;
  end if;
  foreach item in array changed loop
    business := (item ->> 'business_id')::uuid;
    perform ops_live_emit('live:' || business::text || ':person:' || person::text, 'access')
       from (
         select (item ->> 'person_id')::uuid as person
          where tg_table_name in ('memberships', 'actors', 'person_logins', 'access_endings',
                                  'ended_sessions')
         union
         select (item ->> 'delegate_person_id')::uuid where tg_table_name = 'delegations'
         union
         select a.person_id from public.actors a
          where tg_table_name = 'actor_logins'
            and a.business_id = business and a.id = (item ->> 'actor_id')::uuid
         union
         select case g.subject_kind when 'person' then g.subject_id else a.person_id end
           from (with recursive held as (
                   select (item ->> 'id')::uuid as id, item ->> 'subject_kind' as subject_kind,
                          (item ->> 'subject_id')::uuid as subject_id
                    where tg_table_name = 'grants'
                   union
                   select c.id, c.subject_kind, c.subject_id
                     from public.grants c join held on c.parent_grant_id = held.id
                    where c.business_id = business)
                 select * from held) g
           left join public.actors a
             on g.subject_kind = 'actor' and a.business_id = business and a.id = g.subject_id
          where g.subject_kind in ('person', 'actor')
       ) as people
      where person is not null;
  end loop;
  return null;
end;
$$;

create trigger grants_live_access after insert or update or delete on public.grants
  for each row execute function public.live_access_emit();
create trigger delegations_live_access after insert or update or delete on public.delegations
  for each row execute function public.live_access_emit();
create trigger memberships_live_access after insert or update or delete on public.memberships
  for each row execute function public.live_access_emit();
create trigger actors_live_access after insert or update or delete on public.actors
  for each row execute function public.live_access_emit();
create trigger person_logins_live_access after insert or update or delete on public.person_logins
  for each row execute function public.live_access_emit();
create trigger actor_logins_live_access after insert or update or delete on public.actor_logins
  for each row execute function public.live_access_emit();
create trigger access_endings_live_access after insert or update or delete
  on public.access_endings
  for each row execute function public.live_access_emit();
create trigger ended_sessions_live_access after insert on public.ended_sessions
  for each row execute function public.live_access_emit();

-- Who may hear a `live:` topic: a token this API minted, for the topic's
-- business, listing the topic, unexpired. A sign-in token, and any other
-- issuer or audience, hears none. It reads only its argument and the request's
-- claims, and runs as its owner like every function here.
create function public.ops_live_may_receive(topic text)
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
       and topic ~ ('^live:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:'
                    '(board|settings|(party|map|task|conversation|person):'
                    '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$')
      from (select case when pg_input_is_valid(raw, 'jsonb') then raw::jsonb end as claims
              from (select nullif(current_setting('request.jwt.claims', true), '') as raw) given
           ) parsed
     where jsonb_typeof(claims) = 'object'
  ), false)
$$;

-- No one but the owner calls these: the triggers run as the owner. Supabase
-- grants new functions to its API roles by default, so those are revoked by
-- name wherever they exist; plain Postgres has none of them.
revoke all on function public.ops_live_emit(text, text) from public;
revoke all on function public.live_changes_emit() from public;
revoke all on function public.live_scope_left() from public;
revoke all on function public.live_conversation_joined() from public;
revoke all on function public.live_inbox_emit() from public;
revoke all on function public.live_settings_emit() from public;
revoke all on function public.live_access_emit() from public;
revoke all on function public.ops_live_may_receive(text) from public;

do $$
declare
  api_role text;
  fn text;
begin
  foreach api_role in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = api_role) then
      foreach fn in array array['public.ops_live_emit(text, text)', 'public.live_changes_emit()',
                                'public.live_scope_left()', 'public.live_conversation_joined()',
                                'public.live_inbox_emit()', 'public.live_settings_emit()',
                                'public.live_access_emit()', 'public.ops_live_may_receive(text)'] loop
        execute format('revoke all on function %s from %I', fn, api_role);
      end loop;
    end if;
  end loop;
  if to_regnamespace('realtime') is null then
    return;
  end if;
  execute 'grant execute on function public.ops_live_may_receive(text) to authenticated';
  execute $policy$
    create policy ops_live_receive on realtime.messages
      for select to authenticated
      using (extension = 'broadcast' and public.ops_live_may_receive(realtime.topic()))
  $policy$;
end;
$$;
