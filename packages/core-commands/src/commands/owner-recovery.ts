// SPDX-License-Identifier: AGPL-3.0-only
//
// The way back for one named owner who has lost their authenticator (#4075),
// carried out by the endings worker for a request the recovery login made
// (`ops.ask_owner_recovery`, 20261227113000). It is no command: nothing on the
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
//
// The event is sealed under a key of its own (`owner-reset-key.ts`), which the
// caller hands over: this process holds no keyring, and one that does is not
// asked for it, so a missing key can never pass unseen. Its id stands on the reset row.

import { randomUUID } from 'node:crypto';
import {
  endOtherSeenSessions,
  factorLoginLiveElsewhere,
  liveFactor,
  lockAccess,
  OWNER_RESET_EVENT,
  recordFactorRemoved,
} from '../../../core-records/src/index.ts';
import type {
  BusinessId,
  Database,
  OwnerResetKey,
  TenantQuery,
} from '../../../core-records/src/index.ts';
import { payloadDigest } from '../../../core-digest/src/index.ts';
import { auditPayloadDigest } from './audit-digest.ts';
import { writeAuditEvent } from './audit.ts';

export const OWNER_RECOVERY_EVENT: typeof OWNER_RESET_EVENT = OWNER_RESET_EVENT;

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

/** What the event of one reset says and is sealed over. All of it stands in the reset's and the request's rows. */
export interface SealedReset {
  readonly businessId: string;
  readonly actorId: string;
  readonly personId: string;
  readonly loginId: string;
  readonly factorId: string;
  readonly requestId: string;
  readonly resetId: string;
}

const sealedEvent = (key: OwnerResetKey, reset: SealedReset) =>
  ({
    actorId: reset.actorId,
    command: OWNER_RECOVERY_EVENT,
    outcome: 'applied',
    payloadDigest: payloadDigest({
      command: OWNER_RECOVERY_EVENT,
      person: reset.personId,
      login: reset.loginId,
      factor: reset.factorId,
      request: reset.requestId,
      reset: reset.resetId,
    }),
    ownerResetKey: key,
  }) as const;

/** The digest the event of `reset` holds: made here for the writer's trial and for whoever checks one. */
export const sealOwnerReset = (key: OwnerResetKey, reset: SealedReset): string =>
  auditPayloadDigest(reset.businessId, sealedEvent(key, reset));

/** Carries the request out, or does nothing: true when this call did it. */
export async function carryOutOwnerRecovery(
  database: Database,
  request: RecoveryRequest,
  key: OwnerResetKey,
): Promise<boolean> {
  return await database.withBusiness(request.businessId, async (tx) => {
    await lockAccess(tx);
    const owner = await activeOwner(tx, request, 'for update of m');
    if (owner === undefined) return false;
    const { personId } = request;
    const factor = await liveFactor(tx, personId, owner.subject, { lock: true });
    // Another factor than the one that stood when it was asked is not touched.
    if (factor?.status !== 'verified' || factor.id !== request.factorId) return false;
    if (await factorLoginLiveElsewhere(tx, request.loginId)) return false;
    // Last, after every wait for a lock, and on the clock, not the transaction's start.
    if (!(await stillRuns(tx, request))) return false;

    // Sealed before the first write, so a fault in it changes nothing.
    const resetId = randomUUID();
    const reset = { ...request, actorId: owner.actorId, requestId: request.id, resetId };
    const event = sealedEvent(key, reset);
    sealOwnerReset(key, reset);
    const written = await tx.query(
      `insert into public.factor_resets
         (business_id, person_id, login_id, reset_by_actor_id, provider_factor_id,
          recovery_request_id, id, recovery_audit_key_id)
       values ($1, $2::uuid, $3::uuid, $4::uuid, $5, $6::uuid, $7::uuid, $8)
       on conflict (recovery_request_id) do nothing
       returning id`,
      [
        tx.businessId,
        personId,
        request.loginId,
        owner.actorId,
        factor.providerFactorId,
        request.id,
        resetId,
        key.keyId,
      ],
    );
    if (written.length === 0) return false;
    await recordFactorRemoved(tx, { personId, factorId: factor.id, subject: owner.subject });
    await writeAuditEvent(tx, { ...event, operationId: request.id });
    // Last, as in the ordinary reset: its cutoff is then close to the commit.
    await endOtherSeenSessions(tx, personId, undefined, 'factor_change', owner.subject);
    return true;
  });
}

/** The actor of the named owner, read as the act reads them but with no lock; none when they stand no more. */
export const ownerStands = async (
  database: Database,
  named: Pick<RecoveryRequest, 'businessId' | 'personId' | 'loginId'>,
): Promise<string | undefined> =>
  await database.withBusiness(
    named.businessId,
    async (tx) => (await activeOwner(tx, named, ''))?.actorId,
  );

/** The named person while they are an active owner on the named login; the act judges it under the lock. */
async function activeOwner(
  tx: TenantQuery,
  request: Pick<RecoveryRequest, 'personId' | 'loginId'>,
  lock: '' | 'for update of m',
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
      ${lock}`,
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
