// SPDX-License-Identifier: AGPL-3.0-only

import type { Database, TransactionQuery } from '../../packages/core-records/src/index.ts';

export class WriteFailed extends Error {
  readonly code: string;
  constructor(code = 'XX000', message = 'fixture write failed') {
    super(message);
    this.code = code;
  }
}

/** Fail selected statements and optionally change standing after the real rollback. */
export function failingDatabase(
  database: Database,
  fail: (text: string) => Error | undefined,
  afterRollback?: () => Promise<void>,
): Database {
  const wrap = (tx: TransactionQuery): TransactionQuery =>
    new Proxy(tx, {
      get(target, property, receiver) {
        if (property !== 'query') return Reflect.get(target, property, receiver) as unknown;
        return async (text: string, parameters?: readonly unknown[]) => {
          const error = fail(text);
          if (error !== undefined) throw error;
          return await target.query(text, parameters);
        };
      },
    });
  return {
    log: database.log,
    close: () => database.close(),
    withBusiness: async (businessId, run) => {
      try {
        return await database.withBusiness(businessId, (tx) => run(wrap(tx)));
      } catch (error) {
        await afterRollback?.();
        throw error;
      }
    },
  };
}

export const insertsRecords = (text: string): boolean =>
  /insert\s+into\s+(?:public\.)?records\b/iu.test(text);

export const insertsAudit = (text: string): boolean =>
  /insert\s+into\s+(?:public\.)?audit_events\b/iu.test(text);
