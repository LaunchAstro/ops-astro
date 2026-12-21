-- SPDX-License-Identifier: AGPL-3.0-only
-- A reaction changes the conversation without changing the message. Use the
-- same stamp as messages and membership. Its deferred trigger handles Realtime.
create function public.live_chat_reactions()
  returns trigger
  language plpgsql
  security invoker
  set search_path = pg_catalog
as $$
declare
  reaction record := case tg_op when 'DELETE' then old else new end;
  topic text;
begin
  insert into public.live_changes as stamp (business_id, subject_kind, subject_id)
  select c.business_id, 'conversation', r.id
    from public.records c
    join public.record_types t on t.business_id = c.business_id and t.id = c.record_type_id
     and t.key = 'task_comment'
    join public.records r on r.business_id = c.business_id and r.id = c.uuid_4
     and r.deleted_at is null
    join public.record_types rt on rt.business_id = r.business_id and rt.id = r.record_type_id
     and rt.key = 'team_conversation'
    join public.team_conversation_members m on m.business_id = r.business_id
     and m.conversation_id = r.id and m.person_id = reaction.person_id and m.left_at is null
   where c.business_id = reaction.business_id and c.id = reaction.message_id
     and c.deleted_at is null and c.ts_1 >= m.joined_at
     and (c.uuid_3 is null or exists (
       select 1 from public.records root
        where root.business_id = c.business_id and root.id = c.uuid_3
          and root.record_type_id = c.record_type_id and root.uuid_4 = c.uuid_4
          and root.uuid_3 is null and root.deleted_at is null and root.ts_1 >= m.joined_at))
  on conflict (business_id, subject_kind, subject_id)
  do update set changed_xid = excluded.changed_xid, changed_at = excluded.changed_at
        where stamp.changed_xid <> excluded.changed_xid
  returning stamp.business_id::text || ':conversation:' || stamp.subject_id::text into topic;

  if found then
    perform pg_notify('ops_astro_live', topic);
  end if;
  return null;
end;
$$;

revoke all on function public.live_chat_reactions() from public;

create trigger chat_reactions_live
  after insert or delete on public.chat_reactions
  for each row execute function public.live_chat_reactions();
