// SPDX-License-Identifier: AGPL-3.0-only
//
// Which of the cluster's roles a sign-in definer refuses, for proof 6 in
// sign-in-definers.test.ts (#2717). Roles are the cluster's, so other files
// make and drop their own while the loop runs: production-bootstrap's
// superuser `own_<hex>.<project>`, for one. Each listed role is called by its
// quoted name, so a name with a dot or capitals is the role it names, and a
// role the call was not denied to is looked up again after the call. Two are
// then left out, each named in `skipped` with why: a role that no longer
// exists (made and dropped by another file while the loop ran; it holds
// nothing now), and a role that is a superuser (a superuser passes every
// grant; the list leaves out the ones it sees). Every role that still exists
// and is no superuser is judged, whatever its name.

import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import { classify } from './restricted-calls-cases.ts';

/** The two definers' owner, which runs them by owning them. */
export const OWNER = 'ops_astro_sign_in_owner';

type Admin = Pick<AdminConnection, 'execute' | 'transaction'>;

/** A role name as SQL reads it: quoted, so `own_1f.ref` is one role and not a syntax error. */
const quoted = (role: string): string => `"${role.replaceAll('"', '""')}"`;

/** Every role on the cluster but the superusers, the built-ins, the owner, `allowed` and its members. */
export async function rolesBut(admin: Admin, allowed: string): Promise<readonly string[]> {
  const rows = await admin.execute<{ readonly rolname: string }>(
    `select rolname from pg_roles
      where rolname !~ '^pg_' and not rolsuper and rolname <> all($1::text[])
        and not pg_has_role(rolname, $2, 'usage') order by 1`,
    [[allowed, OWNER], allowed],
  );
  return rows.map((row) => row.rolname);
}

/** `text` as `role` (or as the admin), in a transaction of its own: 'ran', or how it was refused. */
export async function callAs(
  admin: Admin,
  role: string | undefined,
  text: string,
  parameters: unknown[] = [],
): Promise<string> {
  try {
    await admin.transaction(async (execute) => {
      if (role !== undefined) await execute(`set local role ${quoted(role)}`);
      await execute(text, parameters);
    });
    return 'ran';
  } catch (error) {
    return classify(error).kind;
  }
}

/** Where a listed role stands now. */
async function standing(admin: Admin, role: string): Promise<'gone' | 'superuser' | 'role'> {
  const [row] = await admin.execute<{ readonly rolsuper: boolean }>(
    'select rolsuper from pg_roles where rolname = $1',
    [role],
  );
  if (row === undefined) return 'gone';
  return row.rolsuper ? 'superuser' : 'role';
}

/** What `judge` found: the roles `text` was not denied to, and the roles left out, each with why. */
export interface Judged {
  readonly undenied: readonly string[];
  readonly skipped: readonly string[];
}

/** Runs `text` as each of `roles`, one after another, and judges each as the header says. */
export async function judge(admin: Admin, roles: readonly string[], text: string): Promise<Judged> {
  const undenied: string[] = [];
  const skipped: string[] = [];
  for (const role of roles) {
    // oxlint-disable-next-line no-await-in-loop -- one role after another
    const outcome = await callAs(admin, role, text);
    if (outcome === 'denied') continue;
    // oxlint-disable-next-line no-await-in-loop -- looked up again after its own call
    const now = await standing(admin, role);
    if (now === 'role') undenied.push(`${role}: ${outcome}`);
    else skipped.push(`${role}: ${now}`);
  }
  return { undenied, skipped };
}
