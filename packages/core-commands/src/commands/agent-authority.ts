// SPDX-License-Identifier: AGPL-3.0-only
//
// The delegation check an agent call answers to, in the order AUTHORITY.md
// puts it, chosen by the operation's `authority` row (`agent-operations.ts`).

import {
  checkDelegatedAuthority,
  excludedFromTakenLaunch,
  resolveDelegation,
  isUuid,
  taskOfRevision,
} from '../../../core-records/src/index.ts';
import type { Delegation, ScopeRequest, TenantQuery } from '../../../core-records/src/index.ts';
import { decideAsAgent } from '../../../core-runtime/src/index.ts';
import { refuseCommand, type CommandRefusal } from './refusal.ts';
import type { TypedOperation } from './agent-operations.ts';
import type { AgentCall, AgentRequest } from './agent-call.ts';
import type { HandlerOutcome } from './outcome.ts';
import { taskOfLease } from './prepare.ts';
import { reviewTaskOf } from './review-agent.ts';

export const NO_DELEGATION_FIXES: readonly string[] = [
  'Present the credential the pickup handed you.',
  'Before a pickup an agent login may only read task.queue, call task.pickup and take its own launch with task.take_launch.',
];

const TAKEN_LAUNCH_FIXES: readonly string[] = [
  'A run taken to answer reads its task and its own delegation and picks up the plan on that task; its pickup sends the run’s own commands and the correction; nothing else.',
  'What it answers is written by the run itself, not by a separate call.',
];

const DOCS_DELEGATION_FIXES: readonly string[] = [
  'Docs are written under a delegation that carries docs:write itself, minted for the task you name.',
];

const PRE_PICKUP_DECISION_FIXES: readonly string[] = [
  'A person decides, with their own credential.',
  ...NO_DELEGATION_FIXES.slice(1),
];

/** What a record or purpose row's check asked, which the final standing check asks again. */
export interface Asked {
  readonly delegation: Delegation;
  readonly request: Parameters<typeof checkDelegatedAuthority>[2];
}

/**
 * What `authorise` answered: the refusal, or `run`, which serves the row
 * under the delegation the check resolved and, on a record row, on the task
 * it checked, so no later step resolves the credential or reads the body's id
 * again. The pre-pickup pair runs under none. `asked` is the check a record or
 * purpose row passed (`agent-standing.ts` asks it again after the last wait).
 */
export type Authorisation<O extends object> =
  | {
      readonly refusal: CommandRefusal;
      /** What the refusal's audit event records beside it: the acting delegation. */
      readonly attempted?: Readonly<Record<string, unknown>>;
    }
  | { readonly run: (operands: O) => Promise<HandlerOutcome>; readonly asked?: Asked };

/** Where a `record` row's check finds its task. */
type SubjectTask = Extract<TypedOperation<object>, { readonly authority: 'record' }>['subjectTask'];

const refusing = <O extends object>(refusal: CommandRefusal): Authorisation<O> => ({ refusal });

/**
 * The delegation check, in the order AUTHORITY.md puts it.
 *
 * Returns the refusal, or `run` when the call may go ahead. The pre-pickup
 * three short-circuit it: there is no delegation to intersect with, and the
 * operations they are bounded to are the ones that cannot touch a task's own
 * data — the queue names reservations, a pickup claims one, and a take hands
 * the launched agent its own launch.
 */
export async function authorise<O extends object>(
  tx: TenantQuery,
  call: AgentCall,
  operation: TypedOperation<O>,
): Promise<Authorisation<O>> {
  const { session, credential, request, declaration } = call;
  if (operation.authority === 'beforePickup') {
    const { serve } = operation;
    return { run: async (operands) => await serve(tx, call, operands) };
  }

  // No credential is an agent login before any pickup, and it reaches the two
  // operations above and nothing else (minimum contract 8.2 case 9): an
  // exclusion, named for what was asked, and a decision named as one.
  if (credential === undefined || credential === '') {
    return refusing(
      operation.authority === 'decision'
        ? refuseCommand(
            'DELEGATION_EXCLUDES_DECISION',
            [request.command],
            PRE_PICKUP_DECISION_FIXES,
          )
        : refuseCommand('DELEGATION_EXCLUDES_OPERATION', [request.command], NO_DELEGATION_FIXES),
    );
  }
  // A helper's handback answers to the credential itself: the runtime binds it
  // to this login and settles that child, live or not (`handBackChild`).
  if (operation.authority === 'helper') {
    const { serve } = operation;
    return { run: async (operands) => await serve(tx, call, operands, credential) };
  }
  const resolved = await resolveDelegation(tx, session.actorId, credential);
  if (!resolved.ok) return refusing(resolved.refusal);
  const delegation = resolved.value;
  // A launch taken to answer reads its task and its own delegation; its
  // pickup's child sends the run's own commands and the correction, whatever
  // actions either delegation carries (`launch-take.ts`).
  if (await excludedFromTakenLaunch(tx, delegation.id, request.command)) {
    return refusing(
      refuseCommand('DELEGATION_EXCLUDES_OPERATION', [request.command], TAKEN_LAUNCH_FIXES),
    );
  }

  // Under a live delegation the agent may ask what it may do: the answer is
  // that delegation's purpose and the pairs of it the delegating person still
  // covers (`capabilitiesOf`). It is an assertion that the agent reaches its
  // task, so it is answered only while the delegation and the person's current
  // grants intersect on that task (root ruling 5). The check is the least the
  // answer claims: `read` on the purpose record. When the person has lost it,
  // the agent is told `DELEGATION_NARROWED` rather than shown a scope it
  // cannot use.
  if (operation.authority === 'purpose') {
    const question: ScopeRequest = {
      collection: delegation.collections[0] ?? 'task',
      action: 'read',
      scope: delegation.purposeScope,
    };
    const reach = await checkDelegatedAuthority(tx, delegation, question);
    const { serve } = operation;
    return reach.ok
      ? {
          run: async (operands) => await serve(tx, call, operands, delegation),
          asked: { delegation, request: question },
        }
      : refusing(reach.refusal);
  }

  if (operation.authority === 'decision') {
    const taskId = (await namedTaskId(tx, request, 'record')) ?? delegation.purposeScope.id;
    // The runtime asks the delegation check and returns its answer. It cannot
    // succeed: `DelegableAction`
    // excludes `decide`, the check refuses it first, and a delegation carrying
    // it cannot be written at all. An ordinary write of one is refused by
    // `delegations_actions_known` (0008:188), the constraint Postgres reports;
    // `delegations_never_decide` (0008:186) is the named second barrier.
    const excluded = await decideAsAgent(tx, delegation, {
      collection: 'task',
      taskId,
    });
    // Provenance (T2g): the refused decision's audit event names the exact
    // delegation that asked, by id and never by credential, and no decision
    // is written. A person's decision has no delegation acting at all.
    return {
      refusal: excluded.ok ? unreachable() : excluded.refusal,
      attempted: { delegationId: delegation.id },
    };
  }

  // A call over the whole business (a create) asks the delegation at that
  // scope, which its one-task purpose never reaches: the check's own
  // `DELEGATION_OUT_OF_PURPOSE`, in its words, and nothing is served.
  if (operation.authority === 'business') {
    const outside = await checkDelegatedAuthority(tx, delegation, {
      collection: declaration.collection,
      action: declaration.action,
      scope: { kind: 'business', id: null },
    });
    return { refusal: outside.ok ? unreachable() : outside.refusal };
  }

  // A Docs write (#2519) is reached only by a delegation that carries its collection: one made
  // for the task's own work is excluded from it outright, never told it is merely out of purpose.
  if (
    operation.subjectTask === 'task' &&
    !delegation.collections.includes(declaration.collection)
  ) {
    return refusing(
      refuseCommand('DELEGATION_EXCLUDES_OPERATION', [request.command], DOCS_DELEGATION_FIXES),
    );
  }
  const named = await namedTaskId(tx, request, operation.subjectTask);
  // A client's questionnaire key is held at its party scope (#2715): the purpose is the
  // client's record, and the person's grant is asked at that client.
  const atParty = operation.subjectTask === 'party' && named !== undefined;
  const question: Asked['request'] = {
    collection: declaration.collection,
    action: declaration.action,
    // Always the record, never the business: a business-scoped request under a
    // delegation is outside its purpose by construction, and the one-task
    // ceiling is the whole of what `purposeScope` buys.
    scope: { kind: 'record', id: named ?? delegation.purposeScope.id },
    ...(atParty ? { grantScope: { kind: 'party', id: named } } : {}),
  };
  const decision = await checkDelegatedAuthority(tx, delegation, question);
  const { serve } = operation;
  // The task checked is the task served: `serve` is handed the id the check
  // was made on, never the body to read again.
  return decision.ok
    ? {
        run: async (operands) => await serve(tx, call, operands, delegation, named),
        asked: { delegation, request: question },
      }
    : refusing(decision.refusal);
}

function unreachable(): never {
  throw new Error('agent-envelope: a delegation permitted a decision or a business-wide call');
}

/**
 * The task a call names, or `undefined` when it names none.
 *
 * A handback names a lease rather than a task, so the task is read from the
 * lease before the authority check rather than taken from the body: an agent
 * that could name the task its handback is "about" could satisfy the one-task
 * check with its own task while settling somebody else's lease. A call that
 * names nothing is checked on the delegation's own scope, which then either
 * matches — and the operation refuses on its own terms — or does not.
 *
 * A `recordId` that is present and not a string never reaches here: the row's
 * operands refuse it first (`recordIdOperand`), because `String([id])` is the
 * id, and the agent's own task would be checked while the one the array
 * prints as was served.
 */
async function namedTaskId(
  tx: TenantQuery,
  request: AgentRequest,
  subjectTask: SubjectTask,
): Promise<string | undefined> {
  // A review body names its task by the open's task or the capture's revision, never by
  // `recordId`. One naming no task in this business is checked on none: the empty id is no
  // record, so the one-task check refuses it as it refuses another task's, and a malformed, a
  // foreign and a fabricated id answer alike.
  if (subjectTask === 'review') return (await reviewTaskOf(tx, request)) ?? '';
  // A Docs write names its task in `taskId`, the row's operands having refused any other shape.
  if (subjectTask === 'task') {
    const taskId = request['taskId'];
    return isUuid(taskId) ? taskId.toLowerCase() : '';
  }
  // The id as sent: `String([id])` is the id, and the array itself would then
  // reach the bound parameter.
  const leaseId = request['leaseId'];
  // A lease call names its task through the lease and nothing else: a stray
  // `recordId` beside a malformed lease id would otherwise steer the check,
  // and the malformed id would answer unlike a fabricated one. Neither names
  // a lease, so both are checked on the purpose scope.
  if (subjectTask === 'lease') {
    return isUuid(leaseId) ? await taskOfLease(tx, leaseId) : undefined;
  }
  // #2644: a contact command is checked on the client it names in `clientRecordId`, never on
  // the person; one naming none falls to `recordId` (a client's own facts, as before).
  if (subjectTask === 'client' && request['clientRecordId'] !== undefined) {
    const clientRecordId = request['clientRecordId'];
    return isUuid(clientRecordId) ? clientRecordId.toLowerCase() : '';
  }
  // #2715: a brand voice read names its client in `clientId`, checked on that client's record.
  if (subjectTask === 'party') {
    const clientId = request['clientId'];
    return isUuid(clientId) ? clientId.toLowerCase() : '';
  }
  // A pin names its task through its revision (C35): a stored pin replayed under another
  // task's delegation is judged on the revision's task, never the presenting delegation's.
  if (subjectTask === 'revision') {
    const revisionId = request['revisionId'];
    return isUuid(revisionId) ? (await taskOfRevision(tx, revisionId))?.taskId : undefined;
  }
  const named = request['recordId'];
  if (typeof named !== 'string') return undefined;
  // One task, however its uuid is spelled: the person entry binds it as a
  // uuid, so an upper-case spelling of the agent's own task is that task and
  // not "another resource".
  return isUuid(named) ? named.toLowerCase() : named;
}
