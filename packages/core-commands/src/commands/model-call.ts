// SPDX-License-Identifier: AGPL-3.0-only
//
// `model.call`, the agent's priced model call (AW-01), through the credential
// broker only.
//
// The call spans a network send, so it cannot be one transaction. It runs as
// the agent entry's own transaction, then the send:
//
// 1. The agent entry, unchanged (`executeAgentOperation`): the agent login,
//    the register lookup and replay, the operands, the delegation on the
//    lease's task, and the body against its surface row. Its serve is the
//    broker's reserve in the same transaction, so the hold, the prompt copy's
//    registration, the register row and the audit event commit as one. A
//    repeat of the operation id replays that row, and two at once cannot
//    both hold: the second waits at `enter`'s door and replays, the
//    register's identity key the backstop.
// 2. After commit, the broker starts, sends through custody and settles, each
//    in its own transaction, re-reading the lease, the delegation and the
//    reservation under their locks (`sendReservedCall`).
//
// The caller is the lease holder the envelope resolved, never the body, and
// the call is unattended: an agent is no person's own session. The model's
// words are handed back once, on the call that made them, and are never
// stored; a replay reports the call as the ledger has it now.
//
// On a carried deployment (#1703) the send is carried to the model agent on
// the owner's machine, with the caller's own token as the line's bearer
// (`task-carriage.ts`); with no token, nothing is carried.

import { payloadDigest } from '../../../core-digest/src/index.ts';
import { isUuid } from '../../../core-records/src/index.ts';
import { lockDropAtSettlement as dropLock } from '../../../core-runtime/src/index.ts';
import type {
  BusinessId,
  Database,
  TenantQuery,
  VerifiedSubject,
} from '../../../core-records/src/index.ts';
import {
  reserveModelCall,
  sendReservedCall,
  type AuditNote,
  type Broker,
  type Handoff,
  type ModelCaller,
  type ModelCallRequest,
  type ModelCallResult,
  type Reservation,
  type ReservedCall,
} from '../../../core-custody/src/index.ts';
import type { AgentRequest } from './agent-call.ts';
import { executeAgentOperation } from './agent-envelope.ts';
import { modelCallRow } from './agent-operations.ts';
import { writeAuditEvent } from './audit.ts';
import { keptRefusedDetail } from './payload.ts';
import { refused, refusedRetaining, type Refused } from './outcome.ts';
import { taskHandoff } from './task-carriage.ts';
import { isCommandRefusal } from './refusal.ts';
import type { CommandHandle, CommandResult } from './register-store.ts';

/** The broker as a deployment configures it. The audit is this layer's, per caller. */
export type ModelBroker = Omit<Broker, 'audit'>;

/**
 * The agent prefix's executor for `model.call`, the composition root's to
 * build. `accessToken` is the bearer the caller presented at the door.
 */
export type ModelCallExecutor = (
  database: Database,
  businessId: BusinessId,
  presented: VerifiedSubject,
  credential: string | undefined,
  request: AgentRequest,
  accessToken?: string,
) => Promise<CommandResult>;

/** What the reserving transaction held, for the send after it commits. */
interface Held {
  readonly caller: ModelCaller;
  readonly request: ModelCallRequest;
  readonly reserved: ReservedCall;
  readonly broker: Broker;
}

/** A carried deployment's handoff for the held call, made with the caller's own token; none elsewhere. */
function carriedFor(
  database: Database,
  businessId: BusinessId,
  presented: VerifiedSubject,
  accessToken: string | undefined,
  held: Held,
): ((callId: string) => Handoff) | undefined {
  const { carrier } = held.broker;
  if (carrier === undefined || accessToken === undefined) return undefined;
  return taskHandoff(database, businessId, presented, accessToken, {
    caller: held.caller,
    request: held.request,
    carrier,
    broker: held.broker,
    timeoutMs: held.reserved.operation.timeoutMs,
  });
}

export function modelCallExecutor(broker: ModelBroker): ModelCallExecutor {
  return async (database, businessId, presented, credential, request, accessToken) => {
    let held: Held | undefined;
    const row = modelCallRow(async (tx, call, operands, delegation) => {
      const caller: ModelCaller = {
        actorId: call.session.actorId,
        delegationId: delegation.id,
        attendedByPersonId: null,
      };
      // A provider drop at settlement records T3e1's drop with the stop (#1623 R1).
      const audited: Broker = { ...broker, audit: auditAs(call.session.actorId), drops: dropLock };
      const stepId = await stepOfLease(tx, operands.leaseId);
      const modelRequest: ModelCallRequest = { ...operands, stepId };
      const reservation = await reserveModelCall(tx, caller, modelRequest, audited);
      if (!reservation.ok) return refusalOf(reservation);
      held = { caller, request: modelRequest, reserved: reservation.reserved, broker: audited };
      return {
        recordId: null,
        revision: null,
        detail: { callId: reservation.reserved.callId, state: 'reserved' },
      };
    });
    const admitted = await executeAgentOperation(
      database,
      businessId,
      presented,
      credential,
      request,
      row,
    );
    if (isCommandRefusal(admitted)) return admitted;
    const callId = String(admitted.detail['callId']);
    // Held by this request and committed: the answer's call is the one it
    // held. Anything else is a replay, including a second attempt that
    // waited at the identity's door, or lost the identity key and was retried.
    if (held === undefined || held.reserved.callId !== callId) {
      return await answerFrom(database, businessId, admitted, callId);
    }
    const sent = await sendReservedCall(
      database,
      businessId,
      held.caller,
      held.request,
      held.reserved,
      held.broker,
      carriedFor(database, businessId, presented, accessToken, held),
    );
    return await answerFrom(database, businessId, admitted, callId, sent);
  };
}

/**
 * The run's step this call bills: the one the lease's attempt was reserved
 * for, so the caller never names it. A lease that is not a lease here, or
 * not bound to exactly one attempt, names none, and the broker refuses the
 * made-up step as it refuses a made-up lease (`LEASE_NOT_OWNED`).
 */
async function stepOfLease(tx: TenantQuery, leaseId: string): Promise<string> {
  if (!isUuid(leaseId)) return '';
  const steps = await tx.query<{ step_id: string }>(
    `select step_id from public.attempts where business_id = $1 and lease_id = $2 limit 2`,
    [tx.businessId, leaseId],
  );
  return steps.length === 1 ? String(steps[0]?.step_id) : '';
}

/** The broker's events, as the caller's, in the broker's transaction. */
export function auditAs(actorId: string): Broker['audit'] {
  return async (tx: TenantQuery, note: AuditNote): Promise<void> => {
    await writeAuditEvent(tx, {
      actorId,
      command: note.action,
      outcome: note.outcome,
      refusalCode: note.refusalCode,
      payloadDigest: payloadDigest(note.detail),
      attempted: note.outcome === 'refused' ? keptRefusedDetail(note.detail) : null,
    });
  };
}

/**
 * AW-10: the reconciliation pass's broker events, as the agent whose
 * delegation made the call. The pass is system work and has no caller of
 * its own, so a call its provider proved never began is released in the
 * name of the agent that held it. A planning reply (AW-04) has no
 * delegation: it is released in the name of its planning envelope's owner,
 * the person who asked for it, as their acting identity. That identity is
 * theirs whether or not it is still active: an owner whose access has ended
 * (C58) is still the one the call was made for, so their active identity is
 * taken first, then their newest.
 */
export const callerAudit: Broker['audit'] = async (tx, note) => {
  const [call] = await tx.query<{ readonly actor_id: string | null }>(
    `select coalesce(d.agent_actor_id, pa.id) as actor_id
       from public.model_calls c
       left join public.delegations d
         on d.business_id = c.business_id and d.id = coalesce(c.caller_delegation_id, c.delegation_id)
       left join public.planning_envelopes e
         on e.business_id = c.business_id and e.id = c.planning_envelope_id
       left join lateral (
         select a.id from public.actors a
          where a.business_id = e.business_id and a.person_id = e.owner_person_id
            and a.kind = 'person'
          order by a.active desc, a.created_at desc
          limit 1
       ) pa on true
      where c.business_id = $1 and c.id = $2`,
    [tx.businessId, note.detail['callId']],
  );
  const actorId = call?.actor_id ?? null;
  if (actorId === null) throw new Error('the call has no actor to write its event as');
  await auditAs(actorId)(tx, note);
};

/** A reserve refusal, made in the register's shape by the broker. One that recorded its step keeps it. */
function refusalOf(reservation: Extract<Reservation, { ok: false }>): Refused {
  return reservation.callId === null
    ? refused(reservation.refusal)
    : refusedRetaining(reservation.refusal);
}

interface LedgerRow {
  readonly state: string;
  readonly reserved_minor: string;
  readonly actual_minor: string | null;
  readonly observed_minor: string | null;
  readonly drop_state: string | null;
  readonly drop_cause: string | null;
  readonly fault: string | null;
  readonly provider_code: string | null;
}

const minor = (value: string | null | undefined): number | null =>
  value === null || value === undefined ? null : Number(value);

/** The model's words, a turn's tools asked for, and whether the call ended its attempt at its limit. */
function answerOf(sent: Extract<ModelCallResult, { ok: true }>): Readonly<Record<string, unknown>> {
  return {
    text: sent.text,
    ...(sent.toolCalls === undefined ? {} : { toolCalls: sent.toolCalls }),
    ...(sent.terminal === undefined ? {} : { terminal: sent.terminal }),
  };
}

/** The call as its ledger row has it now, with the model's words only when this request made them. */
async function answerFrom(
  database: Database,
  businessId: BusinessId,
  admitted: CommandHandle,
  callId: string,
  sent?: ModelCallResult,
): Promise<CommandHandle> {
  const [call] = await database.withBusiness(
    businessId,
    async (tx) =>
      await tx.query<LedgerRow>(
        `select state, reserved_minor::text as reserved_minor, actual_minor::text as actual_minor,
                observed_minor::text as observed_minor, drop_state, drop_cause, fault,
                provider_code
           from public.model_calls where business_id = $1 and id = $2`,
        [tx.businessId, callId],
      ),
  );
  const words = sent === undefined ? {} : sent.ok ? answerOf(sent) : { outcome: sent.code };
  return {
    ...admitted,
    detail: {
      callId,
      state: call?.state ?? null,
      reservedMinor: minor(call?.reserved_minor),
      actualMinor: minor(call?.actual_minor),
      observedMinor: minor(call?.observed_minor),
      drop: call?.drop_state ?? null,
      // AW-10: which drop, whose fault and the provider's code, for the worker's hand-back.
      dropCause: call?.drop_cause ?? null,
      fault: call?.fault ?? null,
      providerCode: call?.provider_code ?? null,
      ...words,
    },
  };
}
