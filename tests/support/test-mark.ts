// SPDX-License-Identifier: AGPL-3.0-only
//
// The test mark for databases a test migrates itself. The shared template
// carries it already (`scripts/migrated-template.ts`), so a clone needs nothing.

import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import { markTestOnly } from '../../scripts/ops/test-mark.ts';

/**
 * Let client-data commands run on this throwaway database, wherever its
 * migrations stop. Before 0058 there is no gate. From the mark's migration on,
 * the mark. Between the two there is nothing to mark, so the installation goes
 * to real with every item done, as the gate itself allows.
 */
export async function admitCommands(admin: AdminConnection): Promise<void> {
  const [at] = await admin.execute<{ gate: boolean; mark: boolean }>(
    `select to_regclass('ops.installation') is not null as gate,
            exists (select from pg_attribute where attrelid = to_regclass('ops.installation')
                     and attname = 'test_only' and not attisdropped) as mark`,
  );
  if (at?.gate !== true) return;
  if (at.mark) {
    await markTestOnly(admin);
    return;
  }
  await admin.execute(
    `insert into ops.gate_items (item, evidence, statement)
     select item,
            case when item = 'privacy-opt-in'
                 then 'https://www.oaic.gov.au/privacy/privacy-registers/privacy-opt-in-register'
                 else 'https://evidence.example/' || item end,
            case when item in ('cloudflare-rolled', 'training-line', 'privacy-opt-in')
                 then 'made up 2026-10-01' end
       from unnest((select open_items from public.first_client_readiness())) as open(item)`,
  );
  await admin.execute(`update ops.installation set mode = 'real'`);
}

/** Take the mark off, as the owner: the state every installation is provisioned in. */
export async function unmark(admin: AdminConnection): Promise<void> {
  await admin.execute('update ops.installation set test_only = false');
}
