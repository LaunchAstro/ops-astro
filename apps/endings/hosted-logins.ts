// SPDX-License-Identifier: AGPL-3.0-only
//
// Whether each database login a hosted endings worker was given is as narrow
// as it must be, asked of the database and not of the setting's name: the
// owner's address put into `DATABASE_URL` would otherwise serve, and lie in a
// file on the worker's machine. A login is too wide when it may become any role
// but itself, its own group and what that group may become, so a group granted
// to it later is caught whatever it can do. It is too wide as well when it is, or
// may become, a role that is a superuser, makes roles or databases, replicates,
// passes row security (the lookup identity alone excepted, for the lookup login
// alone), or owns a table of the product, for an owner may switch its guards
// off. It is judged by `session_user`, before any role is taken. A group that is
// not there is no answer, and the worker doesn't start.

import { connectAsAdmin } from '../../packages/core-records/src/index.ts';

const TOO_WIDE = `
  select exists (
           select 1 from pg_catalog.pg_roles r
            where pg_catalog.pg_has_role(session_user, r.oid, 'member')
              and r.rolname <> session_user
              and not pg_catalog.pg_has_role($2::name, r.oid, 'member'))
      or exists (
           select 1 from pg_catalog.pg_roles r
            where pg_catalog.pg_has_role(session_user, r.oid, 'member')
              and (r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolreplication
                   or (r.rolbypassrls and r.rolname <> $1)))
      or exists (
           select 1 from pg_catalog.pg_class c
             join pg_catalog.pg_namespace n on n.oid = c.relnamespace
            where n.nspname in ('public', 'ops') and c.relkind in ('r', 'p')
              and pg_catalog.pg_has_role(session_user, c.relowner, 'member')) as wide`;

/** Each hosted database setting, the one role past row security its login may take, and its one group. */
const HOSTED_LOGINS = [
  ['DATABASE_URL', '', 'ops_astro_app'],
  ['DATABASE_LOOKUP_URL', 'ops_astro_lookup', 'ops_astro_lookup'],
] as const;

/**
 * The first setting whose login can do more than this worker may, by name; undefined when both
 * are narrow. Throws when one can't be asked, which is no answer.
 */
export async function tooWideLogin(
  env: Readonly<Record<string, string | undefined>>,
): Promise<string | undefined> {
  for (const [name, mayTake, group] of HOSTED_LOGINS) {
    const login = connectAsAdmin(env[name] as string, { source: 'judge' });
    try {
      // oxlint-disable-next-line no-await-in-loop -- one login after the other, each closed first
      const [row] = await login.execute<{ readonly wide: boolean }>(TOO_WIDE, [mayTake, group]);
      if (row?.wide !== false) return name;
    } finally {
      // oxlint-disable-next-line no-await-in-loop -- closed before the next opens
      await login.close();
    }
  }
  return undefined;
}
