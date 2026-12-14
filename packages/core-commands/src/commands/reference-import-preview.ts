// SPDX-License-Identifier: AGPL-3.0-only
import type { Database } from '../../../core-records/src/index.ts';

/** Keep the normal login, quota, authority and gate path while leaving no durable preview writes. */
export function referenceImportDatabase(
  database: Database,
  request: { readonly command: string; readonly apply?: unknown },
): Database {
  if (request.command !== 'reference.import' || request.apply === true) return database;
  return {
    ...database,
    async withBusiness(businessId, run, options) {
      return await database.withBusiness(
        businessId,
        async (tx) => {
          await tx.query('savepoint reference_import_preview');
          const result = await run(tx);
          await tx.query('rollback to savepoint reference_import_preview');
          await tx.query('release savepoint reference_import_preview');
          return result;
        },
        options,
      );
    },
  };
}
