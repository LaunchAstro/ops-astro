// SPDX-License-Identifier: AGPL-3.0-only
//
// The shape of one row of the agent operation table. Types only, so the door's
// checks (`agent-judge.ts`) and a pickup's list (`agent-reach.ts`) read a row
// without depending on the table (`agent-operations.ts`), which serves both.

import type { Delegation, TenantQuery } from '../../../core-records/src/index.ts';
import type { AgentCall, AgentRequest } from './agent-call.ts';
import type { JudgedLast, Refused } from './outcome.ts';
import type { CommandRefusal } from './refusal.ts';

/** What every kind of agent operation carries, over its own operands `O`. */
interface AgentOperationRow<O extends object> {
  /**
   * The identifier fields a read takes, from its person row (`READ_CATALOGUE`),
   * so the two entries refuse the same stray field in the same words. Any
   * other is refused before the operands. Absent on a
   * command, whose identifiers its own operands and handler read.
   */
  readonly identifiers?: readonly string[];
  /** The operands read before any authority, after the system-owned fields. */
  readonly operands: (request: AgentRequest) => O | Refused;
  /** How a stored success is released on replay (`agent-replay.ts`). */
  readonly replay:
    | 'reauthorise'
    | 'correctionRequest'
    | 'pickup'
    | 'serveAgain'
    | 'takeLaunch'
    | 'settledHandback'
    | 'childPickup'
    | 'childHandback';
  /** What an authority refusal keeps, when the operation keeps anything. */
  readonly onRefused?: (
    tx: TenantQuery,
    call: AgentCall,
    operands: O,
    refusal: CommandRefusal,
  ) => Promise<void>;
}

/**
 * One agent operation over its own operands `O`, by the check `authorise`
 * (`agent-authority.ts`) asks, so a row says whether it runs under a
 * delegation and nothing has to find out again:
 *
 * - `beforePickup`, the pair an agent login reaches holding nothing, served
 *   under no delegation;
 * - `purpose`, `read` on the delegation's own purpose record;
 * - `record`, the operation's own collection and action on the task the call
 *   is about, found where `subjectTask` says, and served on that task;
 * - `decision`, the runtime's `decideAsAgent`, which always refuses, so it has
 * no `serve` at all;
 * - `helper`, AW-11's handback: the presented child credential itself, which
 *   the runtime binds to the helper's own login, under no resolved delegation;
 * - `business`, the operation's own key over the whole business, which a
 *   delegation bounded to one task never reaches (`checkDelegatedAuthority`
 *   refuses it `DELEGATION_OUT_OF_PURPOSE`), so it has no `serve` either.
 */
export type TypedOperation<O extends object> =
  | (AgentOperationRow<O> & {
      readonly authority: 'beforePickup';
      readonly serve: (tx: TenantQuery, call: AgentCall, operands: O) => Promise<JudgedLast>;
    })
  | (AgentOperationRow<O> & {
      readonly authority: 'purpose';
      /**
       * The authority `serve` asks beyond that `read`, or `undefined` when it asks none: a
       * record row's own key is the door's question, a purpose row's is only here. Never asked
       * at the door: a pickup's list asks it (`agent-reach.ts`), with the function `serve` uses.
       */
      readonly alsoAsks:
        | ((
            tx: TenantQuery,
            delegation: Delegation,
            taskId: string,
          ) => Promise<CommandRefusal | undefined>)
        | undefined;
      readonly serve: (
        tx: TenantQuery,
        call: AgentCall,
        operands: O,
        delegation: Delegation,
      ) => Promise<JudgedLast>;
    })
  | (AgentOperationRow<O> & {
      readonly authority: 'record';
      /**
       * Where the check finds its task: the body's lease or record, a revision's, a review's, or
       * the body's `taskId` (a Docs write, which also needs its collection in the delegation).
       */
      readonly subjectTask:
        'client' | 'lease' | 'party' | 'record' | 'revision' | 'review' | 'task';
      /**
       * Under the delegation, on the task the check was made on, or
       * `undefined` when the call named none and the check fell back to the
       * delegation's own scope. Never the body read again.
       */
      readonly serve: (
        tx: TenantQuery,
        call: AgentCall,
        operands: O,
        delegation: Delegation,
        taskId: string | undefined,
      ) => Promise<JudgedLast>;
    })
  | (AgentOperationRow<O> & { readonly authority: 'decision' })
  | (AgentOperationRow<O> & {
      readonly authority: 'helper';
      readonly serve: (
        tx: TenantQuery,
        call: AgentCall,
        operands: O,
        credential: string,
      ) => Promise<JudgedLast>;
    })
  | (AgentOperationRow<O> & { readonly authority: 'business' });

/**
 * A row, with its operands type closed over.
 *
 * The table holds rows of different operand types, so what it keeps is the
 * row behind `open`: a step that takes the row runs generic over its `O`,
 * and the operands a row's parser returned reach that row's `serve` and
 * `onRefused` typed, with nothing invented for a field the parser already
 * guaranteed. The same closure trick `authorise` uses for `run`.
 */
export interface AgentOperation {
  readonly authority: TypedOperation<object>['authority'];
  readonly replay: AgentOperationRow<object>['replay'];
  readonly identifiers?: readonly string[];
  open<R>(use: <O extends object>(row: TypedOperation<O>) => R): R;
}
