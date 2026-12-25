// SPDX-License-Identifier: AGPL-3.0-only
//
// What the catalogue says of a write path: the function, the role that owns it
// and all that role may write. Not a suite.

import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';

/** The function's rights and owner, and who may call it. */
export async function pathFacts(
  admin: Pick<AdminConnection, 'execute'>,
  name: string,
): Promise<Record<string, unknown>> {
  const [fn] = await admin.execute<Record<string, unknown>>(
    `select p.prosecdef as definer, p.proconfig as config, r.rolname as owner,
            r.rolsuper or r.rolbypassrls or r.rolcanlogin as beyond_its_path,
            exists (select 1 from pg_auth_members m
                     where m.member = r.oid
                        or (m.roleid = r.oid and (m.inherit_option or m.set_option))) as member,
            has_function_privilege('public', p.oid, 'EXECUTE') as public,
            has_function_privilege('ops_astro_app', p.oid, 'EXECUTE') as application,
            has_function_privilege('ops_astro_worker', p.oid, 'EXECUTE') as worker
       from pg_proc p join pg_roles r on r.oid = p.proowner
      where p.pronamespace = 'public'::regnamespace and p.proname = $1`,
    [name],
  );
  return { ...fn };
}

/** Every table and column privilege the role holds beyond reading, one line each. */
export async function pathWrites(
  admin: Pick<AdminConnection, 'execute'>,
  role: string,
): Promise<readonly string[]> {
  const rows = await admin.execute<{ readonly line: string }>(
    `select c.relname || ' ' || acl.privilege_type as line
       from pg_class c, lateral aclexplode(c.relacl) acl
      where acl.grantee = $1::regrole and acl.privilege_type <> 'SELECT'
     union all
     select a.attrelid::regclass || '.' || a.attname || ' ' || acl.privilege_type
       from pg_attribute a, lateral aclexplode(a.attacl) acl
      where acl.grantee = $1::regrole
      order by 1`,
    [role],
  );
  return rows.map(({ line }) => line);
}
