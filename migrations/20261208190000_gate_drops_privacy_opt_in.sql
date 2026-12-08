-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #2713: the first-client gate drops the privacy opt-in line (0060), Agency
-- Astro's entry on the OAIC's public Privacy Opt-In Register. The owner, 8
-- December 2026: not required by law under the small-business threshold, so
-- the gate no longer asks for it. Every other item and line, and its rule, is
-- unchanged.
--
-- A row an installation already recorded for it is kept, not deleted: it
-- moves whole (link, owner's line, recorded time) to `ops.gate_items_retired`,
-- with the time it was retired. The command's audit row names only the item,
-- so this row is the one record of its evidence. The application's role is
-- granted nothing on the retired table. `ops.gate_items` then holds current
-- items only, and its item list, owner's-line rule and readiness list drop the
-- line; the register link's own check goes with it. A row for it is refused
-- from here on, by the command and by the table.
--
-- The table is locked first, so no row for the line can be recorded between
-- the move and the new item list.

lock table ops.gate_items in access exclusive mode;

create table ops.gate_items_retired (
  item        text        not null,
  evidence    text        not null,
  statement   text,
  recorded_at timestamptz not null,
  retired_at  timestamptz not null default now(),
  constraint gate_items_retired_pkey primary key (item)
);

with moved as (
  delete from ops.gate_items where item = 'privacy-opt-in'
  returning item, evidence, statement, recorded_at
)
insert into ops.gate_items_retired (item, evidence, statement, recorded_at)
select item, evidence, statement, recorded_at from moved;

alter table ops.gate_items drop constraint gate_items_opt_in_register;

alter table ops.gate_items drop constraint gate_items_item_known;
alter table ops.gate_items add constraint gate_items_item_known check (item in (
  'tested-backups', 'second-factor', 'legal-basics', 'privacy-act-statement',
  'overseas-register', 'breach-runbook', 'security-pass', 'phone-alerts',
  'cloudflare-rolled', 'training-line', 'privacy-procedure'
));

-- The owner's line: on the two closing lines left, none on any other item.
alter table ops.gate_items drop constraint gate_items_statement;
alter table ops.gate_items add constraint gate_items_statement check (
  case when item in ('cloudflare-rolled', 'training-line')
       then coalesce(length(statement) <= 500 and statement ~ '^[^[:cntrl:]]+$', false)
       else statement is null
  end
);

create or replace function public.first_client_readiness(out mode text, out open_items text[])
  language sql
  stable
  security invoker
  set search_path = pg_catalog, ops
as $$
  select i.mode,
         array(
           select wanted.item from unnest(array[
             'tested-backups', 'second-factor', 'legal-basics', 'privacy-act-statement',
             'overseas-register', 'breach-runbook', 'security-pass', 'phone-alerts',
             'cloudflare-rolled', 'training-line', 'privacy-procedure'
           ]) as wanted(item)
            where not exists (select 1 from ops.gate_items g where g.item = wanted.item)
            order by wanted.item
         )
    from ops.installation i
$$;
