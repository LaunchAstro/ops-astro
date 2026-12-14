// SPDX-License-Identifier: AGPL-3.0-only
// What migration-runner-reach.test.ts compares and how it reaches into a
// run: the catalogue and ledger a refused run must leave unchanged, and an
// admin connection that runs a step right after one version's ledger insert.

import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import type { EmptyDatabase } from '../support/fresh-database.ts';

export async function snapshot(db: EmptyDatabase): Promise<readonly unknown[]> {
  return await db.admin.execute(
    `
    select (select jsonb_agg(m order by version) from ops.schema_migrations m) as ledger,
           (select jsonb_agg(row(n.nspname, c.relname, c.relkind, c.relowner, c.relacl)
                              order by n.nspname, c.relname)
              from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where n.nspname not like 'pg_%' and n.nspname <> 'information_schema') as relations,
           pg_has_role((select oid from pg_roles where rolname = 'anon'),
                       (select oid from pg_roles where rolname = $1), 'member') as owner_membership,
           (select oid from pg_roles where rolname = 'later_reach_owner') as later_owner`,
    [db.restrictedRole],
  );
}

export function afterLedger(
  admin: AdminConnection,
  version: string,
  runAfter: () => Promise<void>,
): AdminConnection {
  return {
    ...admin,
    async transaction(run, options) {
      return await admin.transaction(
        async (execute) =>
          await run(async <Row>(sql: string, parameters?: readonly unknown[]) => {
            const rows = await execute<Row>(sql, parameters);
            if (
              sql.startsWith('insert into ops.schema_migrations') &&
              parameters?.[0] === version
            ) {
              await runAfter();
            }
            return rows;
          }),
        options,
      );
    },
  };
}
