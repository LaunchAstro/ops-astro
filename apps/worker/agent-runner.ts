// SPDX-License-Identifier: AGPL-3.0-only
//
// The agent's step runner (#1624 R7): `core-agent`'s loop computing an
// accepted plan before its Launch, every call of it through the worker's one
// way to the API (`agent-call.ts`) under the work's own credential. Each turn
// is a `model.call` the broker binds and sends; each tool is the product's
// own command, so the agent's correction is the `live_correction.request` a
// person makes, `{taskId, page, word, replacement}`, at the same door and under
// the same checks. It is stored `locating`; the M5 pins its base revision
// (#1693), and nothing lands until a person decides. Nothing here opens a
// connection: the loop holds no provider, and the tools are the catalogue's
// (`AGENT_TOOLS`).

import {
  attemptState,
  runAttempt,
  type AttemptPorts,
  type BrokerPort,
  type ToolRun,
} from '../../packages/core-agent/src/index.ts';
import {
  AGENT_MODEL_CALL_LIMIT,
  AGENT_TOOLS,
  outcomeOf,
  type EndCode,
  type RunOutcome,
  type ToolCall,
} from '../../packages/core-wire/src/index.ts';
import { settlesNothing, type Answered, type Unanswered } from './agent-call.ts';
import { stopOfRefusal, type Stop } from './refusal-stops.ts';
import type { StepContext, StepEnd, StepRunner } from './step-runner.ts';

export interface AgentRunnerOptions {
  /** The catalogued turn operation each model call names. */
  readonly operation: string;
  /** The words the person's message stands for locally; the broker sends the task itself. */
  readonly task?: string;
}

const LOST: Stop = { refused: 'ANSWER_LOST', recorded: false };

/** A turn's refusal, met by who records it (`refusal-stops.ts`); a fault is an answer lost. */
const turnStopOf = (answer: Unanswered): Stop =>
  'refused' in answer ? stopOfRefusal(answer.refused.code, 'turn') : LOST;

/**
 * A read's or a tool's refusal: a code the worker may end with stands, a lease
 * or lost authority is the server's to record, and any other (a correction the
 * door refuses, `CHANGE_ENVELOPE_EXCEEDED` among them) is `TOOL_REFUSED` (S2010-1).
 */
const stopOf = (answer: Unanswered): Stop =>
  'refused' in answer ? stopOfRefusal(answer.refused.code, 'tool') : LOST;

/** The task a read answers, under its detail as the worker's proposal reads it (`proposal.ts`). */
const taskOf = (answer: Answered): Readonly<Record<string, unknown>> | undefined =>
  answer.detail['task'] as Readonly<Record<string, unknown>> | undefined;

const revisionOf = (answer: Answered): number => Number(taskOf(answer)?.['revision']);

function brokerOver(context: StepContext, operation: string): BrokerPort {
  return {
    turn: async (turn) => {
      const answer = await context.call('model.call', {
        ...context.lease,
        operation,
        kind: 'turn',
        ...turn,
      });
      if (!('body' in answer)) {
        const stop = turnStopOf(answer);
        return { stopped: stop.refused, recorded: stop.recorded };
      }
      const { callId, text, toolCalls, terminal } = answer.detail;
      // No words is no answer: a reply lost and replayed from the ledger, or a
      // send that was not ok (`{outcome}`), never the model's (R1706-F1).
      if (typeof text !== 'string' || 'outcome' in answer.detail) {
        return { stopped: 'ANSWER_LOST', recorded: false };
      }
      return {
        callId: String(callId),
        text,
        toolCalls: (toolCalls ?? []) as readonly ToolCall[],
        ...(terminal === undefined ? {} : { terminal: terminal as RunOutcome }),
      };
    },
  };
}

/**
 * The catalogue's tools, each the product's own command under the work's
 * credential. A request's operation id is the attempt's own and its place in
 * it (#1717), set over whatever the model wrote, so the same attempt asking
 * again replays and no model's id ever names an operation.
 */
function toolsOver(context: StepContext): ReadonlyMap<string, ToolRun> {
  let requests = 0;
  const read: ToolRun = async (args) => {
    const answer = await context.call('task.read', { recordId: args['taskId'] });
    if (!('body' in answer)) return stopOf(answer);
    return { revision: revisionOf(answer), content: JSON.stringify(taskOf(answer)) };
  };
  const request: ToolRun = async (args) => {
    requests += 1;
    const operationId = `correction:${context.attemptId}:${String(requests)}`;
    const answer = await context.call('live_correction.request', { ...args, operationId });
    if (!('body' in answer)) return stopOf(answer);
    const correctionId = String(answer.detail['correctionId']);
    return {
      correctionId,
      content: JSON.stringify({ correctionId, state: answer.detail['state'] }),
    };
  };
  const tools = new Map<string, ToolRun>([
    ['task.read', read],
    ['live_correction.request', request],
  ]);
  const docs =
    (name: string): ToolRun =>
    async (args) => {
      requests += 1;
      const operationId = `docs:${context.attemptId}:${String(requests)}`;
      const answer = await context.call(name, { ...args, taskId: context.taskId, operationId });
      if (!('body' in answer)) return stopOf(answer);
      return { operationId, content: JSON.stringify(answer.detail) };
    };
  for (const name of AGENT_TOOLS.filter((tool) => tool.startsWith('docs.'))) {
    tools.set(name, docs(name));
  }
  return tools;
}

/**
 * The attempt's stop, told to the server. `RUN_ENDED` and a refusal are its
 * answers, but not one that settles nothing (`settlesNothing`). With no answer
 * the server may not have it, so this throws and the worker keeps the work: let
 * go untold, the lease would run out and the sweep start the step again, its
 * turns paid and its Docs pages made twice.
 */
async function tell(context: StepContext, endCode: EndCode): Promise<void> {
  const answer = await context.call('run.end', { ...context.lease, endCode });
  if (settlesNothing(answer)) throw new Error('run.end had no answer; it is told again');
}

/**
 * The runner the worker computes an accepted plan with, the agent's loop in
 * place of the synthetic step. An attempt is computed once, since its turns
 * may already have been sent. A second compute, after a pass that threw, only
 * tells the stop that pass left untold: an answer lost, unless the first
 * compute had come to another. It is never success, and it throws in turn
 * until the server answers.
 */
export function agentRunner(options: AgentRunnerOptions): StepRunner {
  /** Each attempt begun here, by its id, and the stop a second compute tells. */
  const begun = new Map<string, EndCode>();
  return {
    compute: async (context): Promise<StepEnd> => {
      const untold = begun.get(context.attemptId);
      if (untold !== undefined) {
        await tell(context, untold);
        return { outcome: outcomeOf(untold), endCode: untold };
      }
      begun.set(context.attemptId, LOST.refused);
      const end = async (code: EndCode): Promise<void> => {
        begun.set(context.attemptId, code);
        await tell(context, code);
      };
      const first = await context.call('task.read', { recordId: context.taskId });
      if (!('body' in first)) {
        const stop = stopOf(first);
        if (!stop.recorded) await end(stop.refused);
        return { outcome: outcomeOf(stop.refused), endCode: stop.refused };
      }
      const state = attemptState(context.taskId, revisionOf(first), AGENT_TOOLS);
      const ports: AttemptPorts = {
        broker: brokerOver(context, options.operation),
        tools: toolsOver(context),
        end,
      };
      return await runAttempt(
        state,
        ports,
        AGENT_MODEL_CALL_LIMIT,
        undefined,
        options.task ?? 'The task.',
      );
    },
  };
}
