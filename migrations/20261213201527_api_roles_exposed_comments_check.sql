-- SPDX-License-Identifier: AGPL-3.0-only
--
-- API introspection can expose comments without table SELECT. Pin reviewed
-- object addresses and exact text; never echo a refused comment. Stored
-- PostgREST declarations (db_schemas, its db_schema alias and
-- db_extra_search_path) include authenticator and database settings. API-role
-- search paths also bound GraphQL introspection, conservatively even when its
-- extension is absent. External PostgREST configuration must agree with these
-- declarations; a catalogue cannot observe dashboard-only configuration.
-- Changes to this baseline require a reviewed successor, never an in-place edit.

do $$
declare
  caller_path pg_catalog.text := pg_catalog.current_setting('search_path');
  api pg_catalog.oid[];
  exposed pg_catalog.text[] := array['public','graphql_public'];
  declaration pg_catalog.text;
  postgrest_names pg_catalog.bool;
  token pg_catalog.text;
  identifiers pg_catalog.text[];
  quoted pg_catalog.bool;
  i pg_catalog.int4;
  ch pg_catalog.text;
  hit pg_catalog.text;
begin
  set local search_path = pg_catalog, pg_temp;
  select array_agg(oid) into api from pg_roles
   where rolname in ('anon','authenticated','service_role');
  if api is not null then
    for declaration, postgrest_names in
      select current_setting('pgrst.db_schemas',true),true
      union select current_setting('pgrst.db_schema',true),true
      union select current_setting('pgrst.db_extra_search_path',true),true
      union select boot_val,false from pg_show_all_settings() where name='search_path'
      union select substring(v from position('=' in v)+1),split_part(v,'=',1)<>'search_path'
        from pg_db_role_setting s cross join lateral unnest(s.setconfig) v
       where s.setdatabase in (0,(select oid from pg_database where datname=current_database()))
         and (s.setrole=0 or exists(select 1 from pg_roles r where r.oid=s.setrole
              and (r.rolname='authenticator' or r.oid=any(api)
                   or exists(select 1 from unnest(api) x where pg_has_role(x,r.oid,'member')))))
         and split_part(v,'=',1) in ('pgrst.db_schemas','pgrst.db_schema',
                                     'pgrst.db_extra_search_path','search_path')
    loop
      if declaration is null or declaration='' then continue; end if;
      -- PostgREST strips Unicode whitespace that the trims below would keep.
      if declaration ~ '[^ -~]' then
        raise exception 'unreviewed API-exposed comment: malformed schema declaration';
      end if;
      if postgrest_names then
        -- PostgREST splits on commas and trims; case and quote marks are literal.
        -- Keep these names in addition to the conservative SQL spellings below.
        exposed := exposed || array(
          select regexp_replace(name,'^[[:space:]]+|[[:space:]]+$','','g')
            from unnest(string_to_array(declaration,',')) names(name));
      end if;
      -- Split only commas outside quoted identifiers. parse_ident validates
      -- each complete token and resolves case and doubled quotes.
      token := ''; quoted := false; i := 1;
      while i <= length(declaration)+1 loop
        ch := substring(declaration from i for 1);
        if ch='"' then
          token := token || ch;
          if quoted and substring(declaration from i+1 for 1)='"' then
            token := token || '"'; i := i+2; continue;
          end if;
          quoted := not quoted;
        elsif (ch=',' and not quoted) or i=length(declaration)+1 then
          begin
            identifiers := parse_ident(token,true);
            if quoted or cardinality(identifiers)<>1 then raise exception 'invalid schema list'; end if;
          exception when others then
            raise exception 'unreviewed API-exposed comment: malformed schema declaration';
          end;
          if identifiers[1]='$user' then
            exposed := exposed || array(select rolname::text from pg_roles where oid=any(api));
          elsif identifiers[1] not in ('pg_catalog','information_schema','pg_temp')
                and identifiers[1] !~ '^pg_(temp|toast_temp)_[0-9]+$' then
            exposed := array_append(exposed,identifiers[1]);
          end if;
          token := '';
        else
          token := token || ch;
        end if;
        i := i+1;
      end loop;
    end loop;

    with reviewed(classid,objid,subid,description) as (
      values
        ('pg_namespace'::regclass::oid,to_regnamespace('public')::oid,0,'standard public schema'),
        ('pg_class'::regclass::oid,to_regclass('public.live_record_links')::oid,0,
          'The record links that have not ended: the application''s only way to read or write links.'),
        ('pg_proc'::regclass::oid,to_regprocedure('public.contact_link_history(uuid,uuid)')::oid,0,
          'Every contact link between a client and a person in the caller''s business, ended ones included: the application''s only way to see an ended link.'),
        ('pg_proc'::regclass::oid,to_regprocedure('public.contact_link_lock(uuid,uuid)')::oid,0,
          'Locks a client''s live contact link to a person in the caller''s business, answering its id and main mark.'),
        ('pg_proc'::regclass::oid,to_regprocedure('public.contact_link_set_main(uuid,uuid)')::oid,0,
          'Clears a client''s main contact in the caller''s business and, given a live link of that client, marks it main; given any other link, changes nothing.'),
        ('pg_proc'::regclass::oid,to_regprocedure('public.contact_link_set_role(uuid,text)')::oid,0,
          'Sets a live contact link''s role in the caller''s business.'),
        ('pg_proc'::regclass::oid,to_regprocedure('public.end_contact_link(uuid,uuid)')::oid,0,
          'Ends one live contact link in the caller''s business, naming who ended it: the application''s only way to end a link.'),
        ('pg_proc'::regclass::oid,to_regprocedure('public.delete_record_links(uuid[])')::oid,0,
          'Deletes every link, ended ones included, with an end among these records in the caller''s business, before the records themselves go: trash and erasure.')
    )
    select identity.type into hit
      from pg_description d
      cross join lateral pg_identify_object(d.classoid,d.objoid,d.objsubid) identity
     -- Table children have no schema in pg_identify_object; resolve their
     -- owning relation through catalogue OIDs, never from display text.
     left join pg_class parent on parent.oid=case d.classoid
       when 'pg_trigger'::regclass then (select tgrelid from pg_trigger where oid=d.objoid)
       when 'pg_policy'::regclass then (select polrelid from pg_policy where oid=d.objoid)
       when 'pg_rewrite'::regclass then (select ev_class from pg_rewrite where oid=d.objoid)
       else null end
     left join pg_namespace parent_schema on parent_schema.oid=parent.relnamespace
     where ((parse_ident(identity.schema,true))[1]=any(exposed)
              or parent_schema.nspname=any(exposed) or (d.classoid='pg_namespace'::regclass
              and exists(select 1 from pg_namespace n where n.oid=d.objoid and n.nspname=any(exposed))))
       and not exists(select 1 from reviewed r where r.classid=d.classoid and r.objid=d.objoid
                       and r.subid=d.objsubid and r.description=d.description)
     limit 1;
    if hit is not null then
      raise exception 'unreviewed API-exposed comment' using detail='object kind: '||hit;
    end if;
  end if;
  perform pg_catalog.set_config('search_path',caller_path,true);
end;
$$;
