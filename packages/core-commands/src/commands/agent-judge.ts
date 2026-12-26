// SPDX-License-Identifier: AGPL-3.0-only
//
// The delegation's own checks on one agent call, after its credential resolved
// (AUTHORITY.md's order, from `agent-authority.ts`). The door serves on what
// they answer (`authorise`), and a pickup tells its worker which operations they
// pass for its own delegation (`agent-reach.ts`): one judgement, never a copy.

import {
  checkDelegatedAuthority,
  excludedFromTakenLaunch,
} from '../../../core-records/src/index.ts';
import type { Delegation, ScopeRequest, TenantQuery } from '../../../core-records/src/index.ts';
import { refuseCommand, type CommandRefusal } from './refusal.ts';
import type { TypedOperation } from './agent-row.ts';
import type { AgentCall } from './agent-call.ts';

const TAKEN_LAUNCH_FIXES: readonly string[] = [
  'A run taken to answer reads its task and its own delegation and picks up the plan on that task; its pickup sends the run’s own commands and the correction; nothing else.',
  'What it answers is written by the run itself, not by a separate call.',
];

const DOCS_DELEGATION_FIXES: readonly string[] = [
  'Docs are written under a delegation that carries docs:write itself, minted for the task you name.',
];

/** What a record or purpose row's check asked, which the final standing check asks again. */
export interface Asked {
  readonly delegation: Delegation;
  readonly request: Parameters<typeof checkDelegatedAuthority>[2];
}

export function unreachable(): never {
  throw new Error('agent-envelope: a delegation permitted a decision or a business-wide call');
}

/** What `judgeUnder` found: refused, a decision to refuse in its own words, or the check passed. */
export type Judged =
  | { readonly refusal: CommandRefusal }
  | { readonly decision: string; readonly question?: undefined; readonly named?: undefined }
  | { readonly decision?: undefined; readonly question: Asked['request']; readonly named?: string };

/**
 * The delegation's own checks on one call, after the credential resolved: the
 * taken-launch exclusion, then the row's authority kind. Nothing is served or
 * written. `authorise` serves on what it answers, and a pickup lists only
 * operations it passes for its own delegation (`agent-reach.ts`), less any
 * whose own `alsoAsks` refuses. `named` finds the task the call names.
 */
export async function judgeUnder<O extends object>(
  tx: TenantQuery,
  delegation: Delegation,
  call: Pick<AgentCall, 'request' | 'declaration'>,
  operation: TypedOperation<O>,
  named: () => Promise<string | undefined>,
): Promise<Judged> {
  const { request, declaration } = call;
  // A launch taken to answer reads its task and its own delegation; its
  // pickup's child sends the run's own commands and the correction, whatever
  // actions either delegation carries (`launch-take.ts`).
  if (await excludedFromTakenLaunch(tx, delegation.id, request.command)) {
    return {
      refusal: refuseCommand(
        'DELEGATION_EXCLUDES_OPERATION',
        [request.command],
        TAKEN_LAUNCH_FIXES,
      ),
    };
  }
  if (operation.authority === 'purpose') return await judgePurpose(tx, delegation);
  if (operation.authority === 'decision') {
    return { decision: (await named()) ?? delegation.purposeScope.id };
  }
  if (operation.authority === 'business') return await judgeBusiness(tx, delegation, declaration);
  if (operation.authority !== 'record') return { refusal: unreachable() };
  return await judgeRecord(tx, delegation, call, operation, named);
}

// Under a live delegation the agent may ask what it may do: the answer is
// that delegation's purpose and the pairs of it the delegating person still
// covers (`capabilitiesOf`). It is an assertion that the agent reaches its
// task, so it is answered only while the delegation and the person's current
// grants intersect on that task (root ruling 5). The check is the least the
// answer claims: `read` on the purpose record. When the person has lost it,
// the agent is told `DELEGATION_NARROWED` rather than shown a scope it
// cannot use.
async function judgePurpose(tx: TenantQuery, delegation: Delegation): Promise<Judged> {
  const question: ScopeRequest = {
    collection: delegation.collections[0] ?? 'task',
    action: 'read',
    scope: delegation.purposeScope,
  };
  const reach = await checkDelegatedAuthority(tx, delegation, question);
  return reach.ok ? { question } : { refusal: reach.refusal };
}

// A call over the whole business (a create) asks the delegation at that
// scope, which its one-task purpose never reaches: the check's own
// `DELEGATION_OUT_OF_PURPOSE`, in its words, and nothing is served.
async function judgeBusiness(
  tx: TenantQuery,
  delegation: Delegation,
  declaration: AgentCall['declaration'],
): Promise<Judged> {
  const outside = await checkDelegatedAuthority(tx, delegation, {
    collection: declaration.collection,
    action: declaration.action,
    scope: { kind: 'business', id: null },
  });
  return { refusal: outside.ok ? unreachable() : outside.refusal };
}

/** A row judged on the record the call names: its task, or the client's party (#2715). */
async function judgeRecord<O extends object>(
  tx: TenantQuery,
  delegation: Delegation,
  call: Pick<AgentCall, 'request' | 'declaration'>,
  operation: Extract<TypedOperation<O>, { readonly authority: 'record' }>,
  named: () => Promise<string | undefined>,
): Promise<Judged> {
  const { request, declaration } = call;
  // A Docs write (#2519) is reached only by a delegation that carries its collection: one made
  // for the task's own work is excluded from it outright, never told it is merely out of purpose.
  if (
    operation.subjectTask === 'task' &&
    !delegation.collections.includes(declaration.collection)
  ) {
    return {
      refusal: refuseCommand(
        'DELEGATION_EXCLUDES_OPERATION',
        [request.command],
        DOCS_DELEGATION_FIXES,
      ),
    };
  }
  const task = await named();
  // A client's questionnaire key is held at its party scope (#2715): the purpose is the
  // client's record, and the person's grant is asked at that client.
  const atParty = operation.subjectTask === 'party' && task !== undefined;
  const question: Asked['request'] = {
    collection: declaration.collection,
    action: declaration.action,
    // Always the record, never the business: a business-scoped request under a
    // delegation is outside its purpose by construction, and the one-task
    // ceiling is the whole of what `purposeScope` buys.
    scope: { kind: 'record', id: task ?? delegation.purposeScope.id },
    ...(atParty ? { grantScope: { kind: 'party', id: task } } : {}),
  };
  const decision = await checkDelegatedAuthority(tx, delegation, question);
  if (!decision.ok) return { refusal: decision.refusal };
  return task === undefined ? { question } : { question, named: task };
}
