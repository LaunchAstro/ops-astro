// SPDX-License-Identifier: AGPL-3.0-only
//
// What the way back (#4075) asks of the installation's own tables: four
// functions of the database (20261227113000), on a login of its own that takes
// their one role by name, inside a transaction of its own for each call, as a
// pooler hands connections on. It reads no table, and no function reaches the
// key's id or its mark, so this worker cannot approve a key of its own.

import {
  connectAsAdmin,
  isBusinessId,
  RUNTIME_IDLE_SECONDS,
  type AdminConnection,
  type BusinessId,
} from '../../packages/core-records/src/index.ts';
import type { RecoveryRequest } from '../../packages/core-commands/src/index.ts';
import { readAsWritten } from './pass.ts';

const ROLE = 'ops_astro_way_back_worker';
/** For each call. The way back stands first in a pass, so one that hangs would hold up every ending behind it. */
const CALL_MS = 5000;

/** The setting that holds the login. Without it the way back is left alone. */
export const WAY_BACK_LOGIN = 'DATABASE_WAY_BACK_URL';

/** The owner named now, with the id and mark of the key that was placed. */
export interface Named {
  readonly businessId: BusinessId;
  readonly personId: string;
  readonly loginId: string;
  readonly keyId: string | null;
  readonly mark: string | null;
}

export interface WayBackStore {
  readonly named: () => Promise<Named | undefined>;
  /** Requests of the last ten minutes not carried out, of the owner named now and no other. */
  readonly requests: () => Promise<readonly RecoveryRequest[]>;
  /** Keeps this pass's word; false when `loginId` is not the one named now, and nothing is kept. */
  readonly say: (loginId: string, word: string, keyId: string | null) => Promise<boolean>;
  /** Notes a try that failed; null once one is carried out. */
  readonly failed: (fault: string | null) => Promise<void>;
}

interface NamedRow {
  readonly business_id: string;
  readonly person_id: string;
  readonly login_id: string;
  readonly audit_key_id: string | null;
  readonly audit_key_mark: string | null;
}
interface RequestRow {
  readonly id: string;
  readonly business_id: string;
  readonly person_id: string;
  readonly login_id: string;
  readonly factor_id: string;
  readonly asked_at: string;
}

export function wayBackStore(connection: Pick<AdminConnection, 'transaction'>): WayBackStore {
  const call = async <T>(text: string, values: readonly unknown[] = []): Promise<readonly T[]> =>
    await connection.transaction(
      async (execute) => {
        await execute(`set local role ${ROLE}`);
        return (await execute(text, values)) as readonly T[];
      },
      { deadline: Date.now() + CALL_MS },
    );
  return {
    named: async () => {
      const [row] = await call<NamedRow>('select * from ops.way_back_named()');
      if (row === undefined || !isBusinessId(row.business_id)) return undefined;
      return {
        businessId: row.business_id,
        personId: row.person_id,
        loginId: row.login_id,
        keyId: row.audit_key_id,
        mark: row.audit_key_mark,
      };
    },
    requests: async () =>
      (await call<RequestRow>('select * from ops.way_back_requests()')).flatMap((row) =>
        isBusinessId(row.business_id)
          ? [
              {
                id: row.id,
                businessId: row.business_id,
                personId: row.person_id,
                loginId: row.login_id,
                factorId: row.factor_id,
                askedAt: row.asked_at,
              },
            ]
          : [],
      ),
    say: async (loginId, word, keyId) => {
      const [row] = await call<{ readonly kept: boolean }>(
        'select ops.way_back_say($1::uuid, $2::text, $3::text) as kept',
        [loginId, word, keyId],
      );
      return row?.kept === true;
    },
    failed: async (fault) => {
      await call('select ops.way_back_failed($1::text)', [fault]);
    },
  };
}

/**
 * The worker's own login for it, or why there is none, in a word: an address
 * the driver might read otherwise than it is written is not tried, as with the
 * worker's others (`pass.ts`), and never stops the worker. Opening sends
 * nothing yet, and the connection closes when idle, as a migration waits for none.
 */
export function openWayBack(
  environment: Readonly<Record<string, string | undefined>>,
): AdminConnection | 'no-login' | 'malformed-login' {
  const address = environment[WAY_BACK_LOGIN] ?? '';
  if (address === '') return 'no-login';
  if (!readAsWritten(address)) return 'malformed-login';
  try {
    return connectAsAdmin(address, { source: 'way-back', idleSeconds: RUNTIME_IDLE_SECONDS });
  } catch {
    // What the driver threw may carry the address.
    return 'malformed-login';
  }
}
