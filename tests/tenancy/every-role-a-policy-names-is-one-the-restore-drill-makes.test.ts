// SPDX-License-Identifier: AGPL-3.0-only
//
// A database dump keeps a row policy and not the role it names, so the restore
// drill makes those roles before `pg_restore` (`POLICY_ROLES`,
// scripts/ops/drill-restore.mjs), which stops at the first one missing. The
// drill's own cases restore a few made-up tables, so the list is held here
// against every policy of the migrated database.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error -- the operations script is plain JavaScript, with no declaration file
import { SCHEMAS } from '../../scripts/ops/backup-dump.mjs';
// @ts-expect-error -- the operations script is plain JavaScript, with no declaration file
import { POLICY_ROLES } from '../../scripts/ops/drill-restore.mjs';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';

const serverUrl = databaseUrlFromEnvironment();

type Execute = (text: string, parameters?: readonly unknown[]) => Promise<readonly unknown[]>;

/** Every role a policy of the dumped schemas names; `public` is no role to make. */
const named = async (execute: Execute): Promise<readonly string[]> =>
  (
    (await execute(
      `select distinct r.rolname from pg_policy p
         join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
         join pg_roles r on r.oid = any(p.polroles)
        where n.nspname = any($1::text[]) order by 1`,
      [[...SCHEMAS]],
    )) as readonly { readonly rolname: string }[]
  ).map((row) => row.rolname);

describe.skipIf(serverUrl === undefined)('the roles a restore needs', () => {
  let db: FreshDatabase;

  beforeAll(async () => {
    db = await createFreshDatabase({ part: 'policy_roles' });
  }, 120_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('are the ones the drill makes, and no others', async () => {
    expect(await named(db.admin.execute)).toStrictEqual([...POLICY_ROLES].toSorted());
  });

  it('and a policy for a role the drill does not know is seen', async () => {
    const undone = new Error('undone');
    const seen: string[] = [];
    await db.admin
      .transaction(async (execute) => {
        await execute(
          `create policy made_up_people on public.people as permissive for select to ops_astro_trace using (false)`,
        );
        seen.push(...(await named(execute)));
        throw undone;
      })
      .catch((error: unknown) => {
        if (error !== undone) throw error;
      });
    expect(seen.filter((role) => !POLICY_ROLES.includes(role))).toStrictEqual(['ops_astro_trace']);
  });
});
