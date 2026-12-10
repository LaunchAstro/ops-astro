// SPDX-License-Identifier: AGPL-3.0-only
//
// The made-up guard's view check and its one exception. The guard refuses a
// view over a guarded table that runs as a role other than the app's, because
// such a view could write past the guard's judgement of the writer.
// `public.live_record_links` runs as `ops_astro_link_path`, since the app holds
// nothing on `record_links`. A write through a view still runs as its writer,
// so the guard judges the app's write through it as the app's. The view passes
// by exact name and owner, and only while that owner is no superuser, does not
// bypass row security, is no member of the database owner, holds no role, and
// has rights on no guarded table but `record_links`.

import { GUARDED } from './made-up-install.ts';

/** True for `v`, the view under judgement, when it is the live links view as above. */
const liveLinksViewPasses = (owner: string): string => `(v.oid =
  to_regclass('public.live_record_links') and exists (select
    from pg_roles r where r.oid = v.relowner and r.rolname = 'ops_astro_link_path'
     and not r.rolsuper and not r.rolbypassrls and not pg_has_role(r.oid, ${owner}, 'member')
     and not exists (select from pg_auth_members m where m.member = r.oid)
     and not exists (select from (${GUARDED}) g
       where g.oid is distinct from to_regclass('public.record_links')
         and (has_table_privilege(r.oid, g.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
           or has_any_column_privilege(r.oid, g.oid, 'SELECT,INSERT,UPDATE,REFERENCES')))))`;

/** A view over a guarded table that runs as a role other than the app's, the live links view aside. */
export const viewPastTheGuard = (owner: string): string => `exists (select
      from pg_rewrite w join pg_class v on v.oid = w.ev_class
      join pg_depend d on d.classid = 'pg_rewrite'::regclass and d.objid = w.oid
     where d.refobjid in (${GUARDED}) and v.relowner is distinct from
       (select oid from pg_roles where rolname = 'ops_astro_app') and not ${liveLinksViewPasses(owner)})`;
