// SPDX-License-Identifier: AGPL-3.0-only
//
// The database's side of the endings worker's one key (#4075,
// `owner-reset-key.ts` in core-records): laying its mark when it is placed,
// and checking the events that were sealed under it. Where the key itself
// comes from and how it reaches the worker's settings is the release script's.

import { sealOwnerReset } from '../../packages/core-commands/src/index.ts';
import {
  OWNER_RESET_EVENT,
  type AdminConnection,
  type OwnerResetKey,
} from '../../packages/core-records/src/index.ts';

/** Lays `key`'s id and mark, so the worker can tell it from another; what was said under the last is void. */
export async function layOwnerResetMark(
  admin: Pick<AdminConnection, 'execute'>,
  key: OwnerResetKey,
): Promise<void> {
  await admin.execute(
    `insert into ops.owner_recovery_worker (audit_key_id, audit_key_mark) values ($1, $2)
     on conflict (singleton) do update set audit_key_id = excluded.audit_key_id,
       audit_key_mark = excluded.audit_key_mark, said = null, said_at = null, said_key_id = null,
       ready_since = null, failed = null`,
    [key.keyId, key.mark],
  );
}

/** What a look at one reset by the recovery login found. */
export interface CheckedReset {
  /** The reset's row and the id of its key; neither for an event that has no row. */
  readonly reset: string | null;
  readonly keyId: string | null;
  /** `no-event`: the reset stands without its event. `no-reset`: the event stands without its reset. */
  readonly found: 'true' | 'false' | 'key-not-held' | 'no-event' | 'no-reset';
}

interface Row {
  readonly id: string;
  readonly business_id: string;
  readonly person_id: string;
  readonly login_id: string;
  readonly reset_by_actor_id: string;
  readonly recovery_audit_key_id: string;
  readonly request: string;
  readonly factor_id: string;
  readonly actor_id: string | null;
  readonly outcome: string | null;
  readonly payload_digest: string | null;
}

/**
 * Every reset by the recovery login with its event, whose digest is made anew
 * from the two rows under the key named on the first; and before them, every
 * event of that name that belongs to no reset. `keyOf` gives that key: the main keyring's
 * `ownerResetKey`, or whatever keeps a key drawn for this alone.
 */
export async function checkOwnerResets(
  admin: Pick<AdminConnection, 'execute'>,
  keyOf: (keyId: string) => OwnerResetKey | undefined,
): Promise<readonly CheckedReset[]> {
  const rows = await admin.execute<Row & Record<string, unknown>>(
    `select f.id, f.business_id, f.person_id, f.login_id, f.reset_by_actor_id,
            f.recovery_audit_key_id, r.id as request, r.factor_id,
            a.actor_id, a.outcome, a.payload_digest
       from public.factor_resets f
       join ops.owner_recovery_requests r on r.id = f.recovery_request_id
       left join public.audit_events a on a.business_id = f.business_id
        and a.command = $1 and a.operation_id = r.id::text
      order by f.reset_at, f.id`,
    [OWNER_RESET_EVENT],
  );
  const alone = await admin.execute<{ readonly id: string }>(
    `select a.id from public.audit_events a
      where a.command = $1 and not exists (select 1 from public.factor_resets f
              where f.business_id = a.business_id
                and f.recovery_request_id::text = a.operation_id)`,
    [OWNER_RESET_EVENT],
  );
  return [
    ...alone.map(() => ({ reset: null, keyId: null, found: 'no-reset' }) as const),
    ...rows.map((row) => ({
      reset: row.id,
      keyId: row.recovery_audit_key_id,
      found: judged(row, keyOf(row.recovery_audit_key_id)),
    })),
  ];
}

function judged(row: Row, key: OwnerResetKey | undefined): CheckedReset['found'] {
  if (row.payload_digest === null) return 'no-event';
  if (key === undefined) return 'key-not-held';
  const digest = sealOwnerReset(key, {
    businessId: row.business_id,
    actorId: row.reset_by_actor_id,
    personId: row.person_id,
    loginId: row.login_id,
    factorId: row.factor_id,
    requestId: row.request,
    resetId: row.id,
  });
  const same =
    row.payload_digest === digest &&
    row.actor_id === row.reset_by_actor_id &&
    row.outcome === 'applied';
  return same ? 'true' : 'false';
}
