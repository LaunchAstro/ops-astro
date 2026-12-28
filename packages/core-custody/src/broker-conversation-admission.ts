// SPDX-License-Identifier: AGPL-3.0-only
//
// A conversation send judged again at the handoff to custody (#1508, #1509):
// in the caller's own transaction, held open until custody has started, so a
// grant revoked or a session ended after the call's row committed either
// waits for the send or is seen and nothing is sent. The paid path and the
// unpriced one take the same judgement. Moved from `broker-priced.ts`.

import type { TenantQuery } from '../../core-records/src/index.ts';
import { opened } from './broker-admission.ts';
import type { PaidSeams } from './broker-types.ts';
import type { Admission, Admit } from './custody.ts';

/**
 * The judgement at the handoff, in the caller's transaction: the call still
 * `dispatched` under its own lock (a swept call is never sent), then what the
 * send rests on. Admitted, the transaction stays open; at custody's `started`
 * it answers one statement more before custody sends (`go`), so a change to
 * any of it waits for the send, and a transaction lost since the verdict sends
 * nothing. Anything else, including a lock held elsewhere, admits nothing.
 */
export function admission(seams: Pick<PaidSeams, 'asCaller'>, callId: string): Admit {
  return async () => {
    const verdict = opened<Admission | undefined>();
    const step = opened<boolean>();
    const held = opened<boolean>();
    const admitted: Admission = {
      go: async () => {
        step.settle(true);
        return await held.promise;
      },
      end: () => step.settle(false),
    };
    const lost = (): void => {
      verdict.settle(undefined);
      held.settle(false);
    };
    void seams
      .asCaller(async (tx, as) => {
        if (!((await stillDispatched(tx, callId)) && (await as.stillAdmitted()))) return;
        verdict.settle(admitted);
        if (!(await step.promise)) return;
        await tx.query('select 1');
        held.settle(true);
      })
      .then(lost, lost);
    return await verdict.promise;
  };
}

async function stillDispatched(tx: TenantQuery, callId: string): Promise<boolean> {
  const [call] = await tx.query<{ readonly state: string }>(
    'select state from public.model_calls where business_id = $1 and id = $2 for update',
    [tx.businessId, callId],
  );
  return call?.state === 'dispatched';
}
