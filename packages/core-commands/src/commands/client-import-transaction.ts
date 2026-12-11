// SPDX-License-Identifier: AGPL-3.0-only
import type { TenantQuery } from '../../../core-records/src/index.ts';
import type { UncheckedRequest } from './requests.ts';
import type { CommandResult } from './register-store.ts';
import { isCommandRefusal } from './refusal.ts';

/** Preview exercises the real writes and checks, then removes even its audit and register rows. */
export async function clientImportTransaction(
  tx: TenantQuery,
  request: UncheckedRequest,
  run: () => Promise<CommandResult>,
): Promise<CommandResult> {
  await tx.query('savepoint client_import_request');
  const result = await run();
  if (
    request['apply'] !== true ||
    (!isCommandRefusal(result) && result.detail['status'] === 'exists')
  ) {
    await tx.query('rollback to savepoint client_import_request');
  }
  await tx.query('release savepoint client_import_request');
  return result;
}
