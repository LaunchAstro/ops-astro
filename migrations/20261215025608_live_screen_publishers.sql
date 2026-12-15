-- SPDX-License-Identifier: AGPL-3.0-only
-- #3202: mounted screen invalidations through the existing transactional emitter.
-- No row content leaves these functions. Private views name their person;
-- filtered client views hear their client only. OLD and NEW routes both fire,
-- so moving a row withdraws it from its previous readers as well.

create function public.live_screen_client(business uuid, domain text, client uuid)
returns void language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  perform public.ops_live_emit('live:' || business::text || ':' || domain, 'changed');
  if client is not null then
    perform public.ops_live_emit('live:' || business::text || ':' || domain || ':' || client::text, 'changed');
  end if;
end;
$$;

create function public.live_screen_conversation(business uuid, conversation uuid)
returns void language plpgsql security definer set search_path = pg_catalog, public as $$
declare owner uuid;
begin
  if conversation is null then return; end if;
  perform public.ops_live_emit('live:' || business::text || ':agent-conversation:' || conversation::text, 'changed');
  select c.owner_person_id into owner from public.conversations c
    where c.business_id = business and c.id = conversation;
  if owner is not null then
    perform public.ops_live_emit('live:' || business::text || ':agent-history:' || owner::text, 'changed');
  end if;
end;
$$;

create function public.live_screen_route(business uuid, row_value jsonb, route text)
returns void language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  prefix text := 'live:' || business::text || ':';
  target uuid;
  linked record;
begin
  if route = 'ops-all' then
    -- Restore freshness is installation state read by every operations reader.
    for linked in select b.id from public.businesses b loop
      perform public.ops_live_emit('live:' || linked.id::text || ':operations', 'changed');
    end loop;
    return;
  end if;
  if business is null then return; end if;
  if route like 'domain:%' then
    perform public.ops_live_emit(prefix || substr(route, 8), 'changed');
  elsif route like 'account:%' then
    target := (row_value ->> substr(route, 9))::uuid;
    if target is not null then
      perform public.ops_live_emit(prefix || 'account:' || target::text, 'changed');
    end if;
  elsif route = 'actor' then
    target := (row_value ->> 'owner_person_id')::uuid;
    if target is not null then
      perform public.ops_live_emit(prefix || 'agents:' || target::text, 'changed');
    end if;
  elsif route = 'conversation' then
    perform public.live_screen_conversation(business, (row_value ->> 'id')::uuid);
    -- Also reaches the previous owner after a transfer or a deleted parent.
    target := (row_value ->> 'owner_person_id')::uuid;
    perform public.ops_live_emit(prefix || 'agent-history:' || target::text, 'changed');
  elsif route = 'conversation-child' then
    perform public.live_screen_conversation(business, (row_value ->> 'conversation_id')::uuid);
  elsif route = 'conversation-reply' then
    select m.conversation_id into target from public.conversation_messages m
      where m.business_id = business and m.id = (row_value ->> 'message_id')::uuid;
    perform public.live_screen_conversation(business, target);
  elsif route = 'review' then
    target := (row_value ->> 'id')::uuid;
    perform public.ops_live_emit(prefix || 'review:' || target::text, 'changed');
  elsif route = 'review-child' then
    target := (row_value ->> 'review_id')::uuid;
    perform public.ops_live_emit(prefix || 'review:' || target::text, 'changed');
  elsif route = 'review-capture' then
    select r.review_id into target from public.review_revisions r
      where r.business_id = business and r.id = (row_value ->> 'revision_id')::uuid;
    if target is not null then
      perform public.ops_live_emit(prefix || 'review:' || target::text, 'changed');
    end if;
  elsif route = 'correction' or route = 'correction-child' then
    target := (row_value ->> case when route = 'correction' then 'id' else 'correction_id' end)::uuid;
    if target is not null then
      perform public.ops_live_emit(prefix || 'correction:' || target::text, 'changed');
      perform public.ops_live_emit(prefix || 'corrections', 'changed');
    end if;
  elsif route = 'connection' or route = 'connection-child' or route = 'secret' then
    for linked in
      select distinct cc.client_id from public.connection_clients cc
       join public.connections c on c.business_id = cc.business_id and c.id = cc.connection_id
       where cc.business_id = business and
         (case when route = 'secret' then c.secret_id = (row_value ->> 'id')::uuid
               else c.id = (row_value ->> case when route = 'connection' then 'id' else 'connection_id' end)::uuid end)
    loop
      perform public.live_screen_client(business, 'connections', linked.client_id);
    end loop;
    perform public.live_screen_client(business, 'connections', (row_value ->> 'client_id')::uuid);
  elsif route = 'client-domains' then
    target := coalesce(row_value ->> 'client_id', row_value ->> 'id')::uuid;
    perform public.live_screen_client(business, 'connections', target);
    perform public.live_screen_client(business, 'finance', target);
  elsif route = 'secret-scope' then
    perform public.live_screen_client(business, 'secrets', (row_value ->> 'scope_id')::uuid);
  elsif route = 'connection-client' then
    perform public.live_screen_client(business, 'connections', (row_value ->> 'client_id')::uuid);
  elsif route = 'actor-signal' then
    perform public.live_screen_client(business, 'connections', null);
    for linked in select distinct r.uuid_7 as client from public.delegations d
      join public.records r on r.business_id = d.business_id and r.id = d.purpose_scope_id
      where d.business_id = business and d.agent_actor_id = (row_value ->> 'id')::uuid
    loop
      perform public.live_screen_client(business, 'connections', linked.client);
    end loop;
  elsif route = 'redemption' then
    if row_value ->> 'outcome' = 'applied' and row_value ->> 'command' <> 'task.pickup' then
      for linked in select distinct r.uuid_7 as client from public.delegations d
        join public.records r on r.business_id = d.business_id and r.id = d.purpose_scope_id
        where d.business_id = business and d.agent_actor_id = (row_value ->> 'actor_id')::uuid
          and d.purpose_scope_id = (row_value ->> 'subject_record_id')::uuid
      loop
        perform public.live_screen_client(business, 'connections', linked.client);
      end loop;
    end if;
  elsif route = 'model-call' then
    if row_value ->> 'planning_envelope_id' is not null then
      perform public.ops_live_emit(prefix || 'allowance', 'changed');
    end if;
    select t.uuid_7 into target from public.planned_runs p
      join public.records t on t.business_id = p.business_id and t.id = p.task_id
      where p.business_id = business and p.id = (row_value ->> 'run_id')::uuid;
    if row_value ->> 'run_id' is not null then
      perform public.live_screen_client(business, 'finance', target);
    end if;
  elsif route = 'run-finance' then
    select t.uuid_7 into target from public.planned_runs p
      join public.records t on t.business_id = p.business_id and t.id = p.task_id
      where p.business_id = business and p.id = (row_value ->> 'run_id')::uuid;
    perform public.live_screen_client(business, 'finance', target);
  elsif route = 'delegation' then
    select r.uuid_7 into target from public.records r
      where r.business_id = business and r.id = (row_value ->> 'purpose_scope_id')::uuid;
    perform public.live_screen_client(business, 'connections', target);
    perform public.live_screen_client(business, 'finance', target);
  elsif route = 'automation-audit' then
    if row_value ->> 'command' = any(array['activation.change', 'activation.adopt', 'activation.roll_back', 'activation.turn_off', 'approval.revoke']) then
      perform public.ops_live_emit(prefix || 'automation', 'changed');
    end if;
  elsif route = 'correction-approver' then
    for linked in select c.id from public.live_corrections c
      where c.business_id = business and c.decided_by_person_id = (row_value ->> 'id')::uuid
    loop
      perform public.ops_live_emit(prefix || 'correction:' || linked.id::text, 'changed');
      perform public.ops_live_emit(prefix || 'corrections', 'changed');
    end loop;
  elsif route = 'correction-operation' then
    target := (row_value ->> 'record_id')::uuid;
    if exists (select 1 from public.live_corrections c where c.business_id = business and c.id = target) then
      perform public.ops_live_emit(prefix || 'correction:' || target::text, 'changed');
      perform public.ops_live_emit(prefix || 'corrections', 'changed');
    end if;
  elsif route = 'correction-task' then
    for linked in select c.id from public.live_corrections c
      where c.business_id = business and c.task_id = (row_value ->> 'task_id')::uuid
    loop
      perform public.ops_live_emit(prefix || 'correction:' || linked.id::text, 'changed');
      perform public.ops_live_emit(prefix || 'corrections', 'changed');
    end loop;
  elsif route = 'all-clients' then
    for linked in select c.id from public.clients c where c.business_id = business loop
      perform public.live_screen_client(business, 'connections', linked.id);
      perform public.live_screen_client(business, 'finance', linked.id);
    end loop;
    perform public.live_screen_client(business, 'connections', null);
    perform public.live_screen_client(business, 'finance', null);
  elsif route = 'record' then
    if exists (select 1 from public.delegations d where d.business_id = business
       and d.purpose_scope_id = (row_value ->> 'id')::uuid) then
      perform public.live_screen_client(business, 'connections', (row_value ->> 'uuid_7')::uuid);
    end if;
    if exists (select 1 from public.planned_runs p join public.model_calls m
       on m.business_id = p.business_id and m.run_id = p.id
       where p.business_id = business and p.task_id = (row_value ->> 'id')::uuid) then
      perform public.live_screen_client(business, 'finance', (row_value ->> 'uuid_7')::uuid);
    end if;
    for linked in select c.id from public.conversations c where c.business_id = business
      and c.scope_record_id = (row_value ->> 'id')::uuid
    loop
      perform public.live_screen_conversation(business, linked.id);
    end loop;
    -- Reply targets are filtered against their live task on every conversation read.
    for linked in select distinct m.conversation_id as id from public.conversation_reply_targets t
      join public.conversation_messages m on m.business_id = t.business_id and m.id = t.message_id
      where t.business_id = business and t.task_id = (row_value ->> 'id')::uuid
    loop
      perform public.live_screen_conversation(business, linked.id);
    end loop;
    for linked in select c.id from public.live_corrections c where c.business_id = business
      and c.task_id = (row_value ->> 'id')::uuid
    loop
      perform public.ops_live_emit(prefix || 'correction:' || linked.id::text, 'changed');
      perform public.ops_live_emit(prefix || 'corrections', 'changed');
    end loop;
    -- Review pins are records, but their pictures are immutable capture objects.
    for linked in select r.id from public.reviews r where r.business_id = business
      and (r.task_id::text = row_value -> 'data' ->> 'task' or r.task_id = (row_value ->> 'id')::uuid)
    loop
      perform public.ops_live_emit(prefix || 'review:' || linked.id::text, 'changed');
    end loop;
    if exists (select 1 from public.inbox_items i where i.business_id = business
       and i.subject_record_id = (row_value ->> 'id')::uuid) then
      perform public.ops_live_emit(prefix || 'operations', 'changed');
    end if;
  end if;
end;
$$;

create function public.live_screen_changed()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  row_value jsonb;
  business uuid;
  route text;
begin
  if to_regnamespace('realtime') is null then return null; end if;
  -- Transactional sends and the existing emitter's transaction-local dedup
  -- cover row bursts, cascades, savepoints and rollback without another queue.
  foreach row_value in array array[
    case when tg_op <> 'INSERT' then to_jsonb(old) end,
    case when tg_op <> 'DELETE' then to_jsonb(new) end
  ] loop
    if row_value is null then continue; end if;
    business := (row_value ->> 'business_id')::uuid;
    if tg_table_schema = 'ops' then
      business := (row_value ->> 'operator_business_id')::uuid;
      if business is null and tg_table_name <> 'installation' then
        select i.operator_business_id into business from ops.installation i;
      end if;
    end if;
    foreach route in array tg_argv loop
      perform public.live_screen_route(business, row_value, route);
    end loop;
  end loop;
  return null;
end;
$$;

create trigger docs_folders_live_screen after insert or update or delete on public.docs_folders
  for each row execute function public.live_screen_changed('domain:docs');

create trigger docs_pages_live_screen after insert or update or delete on public.docs_pages
  for each row execute function public.live_screen_changed('domain:docs');

create trigger docs_page_versions_live_screen after insert or update or delete on public.docs_page_versions
  for each row execute function public.live_screen_changed('domain:docs');

create trigger business_settings_live_screen after insert or update or delete on public.business_settings
  for each row execute function public.live_screen_changed('domain:settings', 'all-clients');

create trigger budget_caps_live_screen after insert or update or delete on public.budget_caps
  for each row execute function public.live_screen_changed('domain:settings', 'domain:allowance');

create trigger people_live_screen after insert or update or delete on public.people
  for each row execute function public.live_screen_changed('domain:people', 'domain:access', 'domain:operations', 'account:id', 'correction-approver');

create trigger memberships_live_screen after insert or update or delete on public.memberships
  for each row execute function public.live_screen_changed('domain:people', 'domain:access', 'domain:operations', 'account:person_id');

create trigger person_availability_live_screen after insert or update or delete on public.person_availability
  for each row execute function public.live_screen_changed('domain:people', 'account:person_id');

create trigger person_logins_live_screen after insert or update or delete on public.person_logins
  for each row execute function public.live_screen_changed('domain:people', 'domain:access', 'domain:operations', 'account:person_id');

create trigger actors_live_screen after insert or update or delete on public.actors
  for each row execute function public.live_screen_changed('domain:people', 'domain:operations', 'actor', 'actor-signal', 'account:person_id');

create trigger grants_live_screen after insert or update or delete on public.grants
  for each row execute function public.live_screen_changed('domain:access', 'domain:operations');

create trigger delegations_live_screen after insert or update or delete on public.delegations
  for each row execute function public.live_screen_changed('domain:access', 'delegation');

create trigger person_preferences_live_screen after insert or update or delete on public.person_preferences
  for each row execute function public.live_screen_changed('account:person_id');

create trigger time_entries_live_screen after insert or update or delete on public.time_entries
  for each row execute function public.live_screen_changed('account:person_id');

create trigger custody_secrets_live_screen after insert or update or delete on public.custody_secrets
  for each row execute function public.live_screen_changed('secret-scope', 'secret');

create trigger connections_live_screen after insert or update or delete on public.connections
  for each row execute function public.live_screen_changed('connection');

create trigger connection_clients_live_screen after insert or update or delete on public.connection_clients
  for each row execute function public.live_screen_changed('connection-client');

create trigger connection_repairs_live_screen after insert or update or delete on public.connection_repairs
  for each row execute function public.live_screen_changed('connection-child');

create trigger clients_live_screen after insert or update or delete on public.clients
  for each row execute function public.live_screen_changed('client-domains');

create trigger graduation_classes_live_screen after insert or update or delete on public.graduation_classes
  for each row execute function public.live_screen_changed('connection-client');

create trigger standing_mandates_live_screen after insert or update or delete on public.standing_mandates
  for each row execute function public.live_screen_changed('connection-client');

create trigger conversations_live_screen after insert or update or delete on public.conversations
  for each row execute function public.live_screen_changed('conversation');

create trigger conversation_messages_live_screen after insert or update or delete on public.conversation_messages
  for each row execute function public.live_screen_changed('conversation-child');

create trigger conversation_wrap_ups_live_screen after insert or update or delete on public.conversation_wrap_ups
  for each row execute function public.live_screen_changed('conversation-child');

create trigger conversation_agent_members_live_screen after insert or update or delete on public.conversation_agent_members
  for each row execute function public.live_screen_changed('conversation-child');

create trigger conversation_reply_snapshots_live_screen after insert or update or delete on public.conversation_reply_snapshots
  for each row execute function public.live_screen_changed('conversation-reply');

create trigger conversation_reply_targets_live_screen after insert or update or delete on public.conversation_reply_targets
  for each row execute function public.live_screen_changed('conversation-reply');

create trigger live_corrections_live_screen after insert or update or delete on public.live_corrections
  for each row execute function public.live_screen_changed('correction');

create trigger live_correction_receipts_live_screen after insert or update or delete on public.live_correction_receipts
  for each row execute function public.live_screen_changed('correction-child');

create trigger live_correction_proposals_live_screen after insert or update or delete on public.live_correction_proposals
  for each row execute function public.live_screen_changed('correction-child');

create trigger live_correction_revert_asks_live_screen after insert or update or delete on public.live_correction_revert_asks
  for each row execute function public.live_screen_changed('correction-child');

create trigger live_correction_reviews_live_screen after insert or update or delete on public.live_correction_reviews
  for each row execute function public.live_screen_changed('correction-child');

create trigger reviews_live_screen after insert or update or delete on public.reviews
  for each row execute function public.live_screen_changed('review');

create trigger review_revisions_live_screen after insert or update or delete on public.review_revisions
  for each row execute function public.live_screen_changed('review-child');

create trigger review_captures_live_screen after insert or update or delete on public.review_captures
  for each row execute function public.live_screen_changed('review-capture');

create trigger review_pin_carries_live_screen after insert or update or delete on public.review_pin_carries
  for each row execute function public.live_screen_changed('review-child');

create trigger review_change_requests_live_screen after insert or update or delete on public.review_change_requests
  for each row execute function public.live_screen_changed('review-child');

create trigger review_decisions_live_screen after insert or update or delete on public.review_decisions
  for each row execute function public.live_screen_changed('review-child');

create trigger review_media_assets_live_screen after insert or update or delete on public.review_media_assets
  for each row execute function public.live_screen_changed('review-child');

create trigger review_astra_reviews_live_screen after insert or update or delete on public.review_astra_reviews
  for each row execute function public.live_screen_changed('review-child');

create trigger records_live_screen after insert or update or delete on public.records
  for each row execute function public.live_screen_changed('record');

create trigger planning_envelopes_live_screen after insert or update or delete on public.planning_envelopes
  for each row execute function public.live_screen_changed('domain:allowance');

create trigger model_calls_live_screen after insert or update or delete on public.model_calls
  for each row execute function public.live_screen_changed('model-call');

create trigger handback_reports_live_screen after insert or update or delete on public.handback_reports
  for each row execute function public.live_screen_changed('run-finance');

create trigger privacy_incidents_live_screen after insert or update or delete on public.privacy_incidents
  for each row execute function public.live_screen_changed('domain:operations');

create trigger legal_document_versions_live_screen after insert or update or delete on public.legal_document_versions
  for each row execute function public.live_screen_changed('domain:operations');

create trigger inbox_items_live_screen after insert or update or delete on public.inbox_items
  for each row execute function public.live_screen_changed('domain:operations');

create trigger gates_live_screen after insert or update or delete on public.gates
  for each row execute function public.live_screen_changed('domain:operations');

create trigger task_delete_requests_live_screen after insert or update or delete on public.task_delete_requests
  for each row execute function public.live_screen_changed('domain:operations');

create trigger automation_definitions_live_screen after insert or update or delete on public.automation_definitions
  for each row execute function public.live_screen_changed('domain:automation');

create trigger definition_versions_live_screen after insert or update or delete on public.definition_versions
  for each row execute function public.live_screen_changed('domain:automation');

create trigger activations_live_screen after insert or update or delete on public.activations
  for each row execute function public.live_screen_changed('domain:automation');

create trigger standing_approvals_live_screen after insert or update or delete on public.standing_approvals
  for each row execute function public.live_screen_changed('domain:automation');

create trigger standing_approval_revocations_live_screen after insert or update or delete on public.standing_approval_revocations
  for each row execute function public.live_screen_changed('domain:automation');

create trigger activation_occurrences_live_screen after insert or update or delete on public.activation_occurrences
  for each row execute function public.live_screen_changed('domain:automation');

create trigger occurrence_dispatches_live_screen after insert or update or delete on public.occurrence_dispatches
  for each row execute function public.live_screen_changed('domain:automation');

create trigger audit_events_live_screen after insert or update or delete on public.audit_events
  for each row execute function public.live_screen_changed('automation-audit', 'redemption');

create trigger invitations_live_screen after insert or update or delete on public.invitations
  for each row execute function public.live_screen_changed('domain:access');

create trigger security_alert_log_live_screen after insert or update or delete on ops.security_alert_log
  for each row execute function public.live_screen_changed('domain:operations');

create trigger last_tested_restore_live_screen after insert or update or delete on ops.last_tested_restore
  for each row execute function public.live_screen_changed('ops-all');

create trigger installation_live_screen after insert or update or delete on ops.installation
  for each row execute function public.live_screen_changed('domain:operations');

create trigger leases_live_screen after insert or update or delete on public.leases
  for each row execute function public.live_screen_changed('correction-task');

create trigger operations_live_screen after insert or update or delete on public.operations
  for each row execute function public.live_screen_changed('correction-operation');

create trigger team_conversation_members_live_screen after insert or update or delete on public.team_conversation_members
  for each row execute function public.live_screen_changed('account:person_id', 'domain:operations');

create trigger tripwires_live_screen after insert or update or delete on public.tripwires
  for each row execute function public.live_screen_changed('connection-client');

create trigger night_round_steps_live_screen after insert or update or delete on public.night_round_steps
  for each row execute function public.live_screen_changed('connection-client');

create trigger run_definition_pins_live_screen after insert or update or delete on public.run_definition_pins
  for each row execute function public.live_screen_changed('run-finance');

-- No application, browser or hosted role can call a publisher directly.
revoke all on function public.live_screen_client(uuid,text,uuid) from public, ops_astro_app;
revoke all on function public.live_screen_conversation(uuid,uuid) from public, ops_astro_app;
revoke all on function public.live_screen_route(uuid,jsonb,text) from public, ops_astro_app;
revoke all on function public.live_screen_changed() from public, ops_astro_app;
do $$ declare role_name text; begin
  foreach role_name in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke all on function public.live_screen_client(uuid,text,uuid) from %I', role_name);
      execute format('revoke all on function public.live_screen_conversation(uuid,uuid) from %I', role_name);
      execute format('revoke all on function public.live_screen_route(uuid,jsonb,text) from %I', role_name);
      execute format('revoke all on function public.live_screen_changed() from %I', role_name);
    end if;
  end loop;
end $$;
