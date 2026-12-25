-- SPDX-License-Identifier: AGPL-3.0-only
-- Platform objects and grants from the hosted migration rehearsal.
create schema if not exists realtime;
create table if not exists realtime.messages (id bigserial primary key, topic text not null, extension text not null default 'broadcast', payload jsonb, event text, private boolean default false, updated_at timestamp default now(), inserted_at timestamp default now());
alter table realtime.messages enable row level security;
create or replace function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true), '')::text $$;
create or replace function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void language plpgsql as $$ begin insert into realtime.messages(payload, event, topic, private) values (payload, event, topic, private); end $$;
grant usage on schema realtime to postgres, authenticated, anon;
grant execute on function realtime.send(jsonb,text,text,boolean), realtime.topic() to postgres;
grant select, insert on realtime.messages to postgres, authenticated;
