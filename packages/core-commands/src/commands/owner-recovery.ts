// SPDX-License-Identifier: AGPL-3.0-only
//
// The way back for one named owner who has lost their authenticator (#4075),
// carried out by the endings worker for a request the recovery login made
// (`ops.ask_owner_recovery`, 20261227110000). It is no command: nothing on the
// API reaches it, and it takes a request, never a person to choose.
//
// Three rules of the ordinary reset (`factor-reset.ts`) are left out ON
// PURPOSE, as here the owner has nobody else. Never use this for anybody but
// the owner the installation names:
//   1. not one's own person: the reset is recorded as the owner's own act;
//   2. a fresh second factor of the asker: it is the thing that is lost;
//   3. the asker's rank: the recovery login has none, and names nobody.
// What stands in their place is a password only the owner holds.
//
// One transaction does it all or nothing: the factor recorded removed, the
// reset row that carries the request's number and owes the provider its step,
// the audit event, every session ended. The row is unique by request, so two
// workers, or one started again, carry it out once; and it is what
// `ops.owner_recovery_state` and the owner's mail read, so nobody stamps the
// request. The event's name says it was asked with the recovery login: the
// database knows that somebody held that password, not who.

import {
  endOtherSeenSessions,
  factorLoginLiveElsewhere,
  liveFactor,
  lockAccess,
  recordFactorRemoved,
} from '../../../core-records/src/index.ts';
import type { BusinessId, Database, TenantQuery } from '../../../core-records/src/index.ts';
import { payloadDigest } from '../../../core-digest/src/index.ts';
import { writeAuditEvent } from './audit.ts';

export const OWNER_RECOVERY_EVENT = 'owner.reset_by_recovery_login';

/** A request as the worker reads it. */
export interface RecoveryRequest {
  readonly id: string;
  readonly businessId: BusinessId;
  readonly personId: string;
  readonly loginId: string;
  readonly factorId: string;
  /** The database's own text of the time, so no precision is lost on the way back. */
  readonly askedAt: string;
}

/** Carries the request out, or does nothing: true when this call did it. */
export async function carryOutOwnerRecovery(
  database: Database,
  request: RecoveryRequest,
): Promise<boolean> {
  return await database.withBusiness(request.businessId, async (tx) => {
    await lockAccess(tx);
    const owner = await activeOwner(tx, request);
    if (owner === undefined) return false;
    const { personId } = request;
    const factor = await liveFactor(tx, personId, owner.subject, { lock: true });
    // Another factor than the one that stood when it was asked is not touched.
    if (factor?.status !== 'verified' || factor.id !== request.factorId) return false;
    if (await factorLoginLiveElsewhere(tx, request.loginId)) return false;
    // Last, after every wait for a lock, and on the clock, not the transaction's start.
    if (!(await stillRuns(tx, request))) return false;

    const written = await tx.query(
      `insert into public.factor_resets
         (business_id, person_id, login_id, reset_by_actor_id, provider_factor_id, recovery_request_id)
       values ($1, $2::uuid, $3::uuid, $4::uuid, $5, $6::uuid)
       on conflict (recovery_request_id) do nothing
       returning id`,
      [
        tx.businessId,
        personId,
        request.loginId,
        owner.actorId,
        factor.providerFactorId,
        request.id,
      ],
    );
    if (written.length === 0) return false;
    await recordFactorRemoved(tx, { personId, factorId: factor.id, subject: owner.subject });
    await writeAuditEvent(tx, {
      actorId: owner.actorId,
      command: OWNER_RECOVERY_EVENT,
      operationId: request.id,
      outcome: 'applied',
      payloadDigest: payloadDigest({
        command: OWNER_RECOVERY_EVENT,
        person: personId,
        request: request.id,
      }),
    });
    // Last, as in the ordinary reset: its cutoff is then close to the commit.
    await endOtherSeenSessions(tx, personId, undefined, 'factor_change', owner.subject);
    return true;
  });
}

/** The named person while they are an active owner on the named login, judged under the lock. */
async function activeOwner(
  tx: TenantQuery,
  request: RecoveryRequest,
): Promise<{ readonly subject: string; readonly actorId: string } | undefined> {
  const rows = await tx.query<{ readonly subject: string; readonly actor: string }>(
    `select l.subject, a.id as actor
       from public.memberships m
       join public.person_logins pl on pl.business_id = m.business_id
        and pl.person_id = m.person_id and pl.login_id = $3::uuid and pl.active
       join public.logins l on l.business_id = pl.business_id and l.id = pl.login_id
        and l.provider = 'supabase'
       join public.actors a on a.business_id = m.business_id
        and a.person_id = m.person_id and a.kind = 'person' and a.active
      where m.business_id = $1 and m.person_id = $2::uuid and m.active and m.role_key = 'owner'
        and not exists (select 1 from public.access_endings e
              where e.business_id = l.business_id and e.login_id = l.id)
      order by a.created_at, a.id limit 1
      for update of m`,
    [tx.businessId, request.personId, request.loginId],
  );
  const [row] = rows;
  return row === undefined ? undefined : { subject: row.subject, actorId: row.actor };
}

/** Under ten minutes old, and no recovery carried out in the last 24 hours. */
async function stillRuns(tx: TenantQuery, request: RecoveryRequest): Promise<boolean> {
  const [row] = await tx.query<{ readonly runs: boolean }>(
    `select $2::timestamptz > clock_timestamp() - interval '10 minutes'
        and not exists (select 1 from public.factor_resets f
              where f.business_id = $1 and f.recovery_request_id is not null
                and f.reset_at > clock_timestamp() - interval '24 hours') as runs`,
    [tx.businessId, request.askedAt],
  );
  return row?.runs === true;
}
