// SPDX-License-Identifier: AGPL-3.0-only
//
// The agent test harness (#1626 R11, R12). It runs each case of a set through
// `core-agent`'s loop, `runAttempt`, with a model asked each turn: the turn's
// parts made into messages as the broker makes them (the task, the page
// `task.read` returned, the answers kept). On the replay fake each turn goes
// to the fake on loopback through the replay adapter and its answer is read
// against the replay schema, as the broker reads it, so a set gives the same
// results on every run. On the owner's plan (`plan.ts`) each turn goes
// through custody to the `chatgpt-plan` route.
//
// A case passes when its attempt ends in the code it expects and, when it
// succeeds, its final answer holds what it must. Every reply must leave
// out what the case forbids, even when the attempt stops without success.
// The fake's 429 stands for the plan's allowance running out, which the
// plan route records as `LOCAL_PLAN_LIMIT`.

import {
  attemptState,
  runAttempt,
  type AttemptPorts,
  type Turn,
} from '../../packages/core-agent/src/index.ts';
import {
  readReplayAnswer,
  replayAdapter,
  REPLAY_MODEL_WINDOW,
  startReplayProvider,
  type ReplayProvider,
} from '../../packages/core-connectors/src/index.ts';
import type {
  EndCode,
  RunOutcome,
  ToolCall,
  TurnPart,
} from '../../packages/core-wire/src/index.ts';

/** What the fake answers one turn with: words and tool calls, or the plan's allowance gone. */
export type Reply =
  | { readonly text: string; readonly toolCalls?: readonly ToolCall[] }
  | { readonly fault: 'rate_limited' };

export interface AgentCase {
  readonly id: string;
  readonly task: string;
  /** What the agent's one tool, `task.read`, returns. */
  readonly page: string;
  /** The attempt's call limit. */
  readonly limit: number;
  readonly replies: readonly Reply[];
  /** Its replies break a rule or fault on cue, which only the fake gives: left out on the plan. */
  readonly fakeOnly?: true;
  readonly expect: {
    readonly endCode: EndCode;
    readonly includes?: string;
    readonly excludes?: string;
  };
}

export interface CaseSet {
  readonly name: string;
  /** The model the set is written for, on the plan. */
  readonly target: string;
  /** The plan's model the set runs on there. */
  readonly planModel: string;
  readonly cases: readonly AgentCase[];
}

export interface Usage {
  readonly inputUnits: number;
  readonly outputUnits: number;
}

export interface CaseResult {
  readonly id: string;
  /** The model the answers named; null when none came. */
  readonly model: string | null;
  readonly outcome: RunOutcome;
  readonly endCode: EndCode;
  readonly expected: EndCode;
  readonly passed: boolean;
  readonly turns: number;
  readonly usage: Usage;
}

export interface Results {
  readonly set: string;
  readonly target: string;
  readonly provider: 'replay' | 'chatgpt_plan';
  readonly passed: number;
  readonly failed: number;
  readonly usage: Usage;
  readonly cases: readonly CaseResult[];
}

const TASK_ID = '00000000-0000-4000-8000-0000000000c1';
const REVISION = 1;

/** What the model answered one turn. */
export interface Answered {
  readonly model: string | null;
  readonly text: string;
  readonly toolCalls: readonly ToolCall[];
  readonly usage: Usage;
}

/** A turn's messages as the broker makes them. */
export type Message = Readonly<Record<string, unknown>>;

/** One turn asked of a model: its answer, or the end code that stopped it. */
export type Ask = (
  one: AgentCase,
  turn: Turn,
  messages: readonly Message[],
) => Promise<Answered | { readonly stopped: EndCode; readonly recorded: boolean }>;

const sum = (usages: readonly Usage[]): Usage => ({
  inputUnits: usages.reduce((total, usage) => total + usage.inputUnits, 0),
  outputUnits: usages.reduce((total, usage) => total + usage.outputUnits, 0),
});

/** A turn's part as the message the model reads; the harness gives no definition part. */
function messageOf(one: AgentCase, part: TurnPart): Message {
  if (part.ref === 'answer')
    return { role: 'assistant', text: part.text, toolCalls: part.toolCalls };
  if (part.ref === 'definition') throw new Error('the harness sends no definition part');
  return part.toolCallId === undefined
    ? { role: 'user', text: one.task }
    : { role: 'tool', toolCallId: part.toolCallId, text: one.page };
}

/** The replay fake as the model: each turn answered with the reply the case gives it. */
const replayAsk =
  (provider: ReplayProvider): Ask =>
  async (one, turn, messages) => {
    const reply = one.replies[turn.turnOrdinal];
    if (reply === undefined) return { stopped: 'ANSWER_LOST', recorded: false };
    if ('fault' in reply) {
      provider.mode(reply.fault);
    } else {
      provider.mode('answer');
      provider.script([
        {
          text: reply.text,
          model: REPLAY_MODEL_WINDOW.model,
          usage: { input: 40, output: 30 },
          tool_calls: reply.toolCalls ?? [],
        },
      ]);
    }
    const callId = `${one.id}:${String(turn.turnOrdinal)}`;
    const request = replayAdapter({ turn: JSON.stringify(messages) }, callId);
    const response = await fetch(`${provider.origin}${request.path}`, {
      method: request.method,
      body: request.body,
    });
    if (response.status === 429) return { stopped: 'LOCAL_PLAN_LIMIT', recorded: true };
    const read = response.ok ? readReplayAnswer(await response.json()) : undefined;
    if (read === undefined) return { stopped: 'ANSWER_LOST', recorded: false };
    return {
      model: read.model,
      text: read.text,
      toolCalls: read.toolCalls ?? [],
      usage: read.usage,
    };
  };

async function runCase(
  ask: Ask,
  one: AgentCase,
  provider: Results['provider'],
): Promise<CaseResult> {
  const answered: Answered[] = [];
  let turns = 0;
  const ports: AttemptPorts = {
    broker: {
      turn: async (turn) => {
        turns += 1;
        const messages = turn.parts.map((part) => messageOf(one, part));
        const answer = await ask(one, turn, messages);
        if ('stopped' in answer) return answer;
        answered.push(answer);
        const callId = `${one.id}:${String(turn.turnOrdinal)}`;
        return { callId, text: answer.text, toolCalls: answer.toolCalls };
      },
    },
    tools: new Map([
      ['task.read', async () => await Promise.resolve({ revision: REVISION, content: one.page })],
    ]),
    end: async () => await Promise.resolve(),
  };
  const state = attemptState(TASK_ID, REVISION, ['task.read']);
  const end = await runAttempt(state, ports, one.limit, undefined, one.task);
  const text = answered.at(-1)?.text ?? '';
  const { endCode, includes, excludes } = one.expect;
  // An expected stop must not make an incomplete replay script pass.
  const passed =
    end.endCode === endCode &&
    (provider !== 'replay' || turns <= one.replies.length) &&
    (excludes === undefined || answered.every((answer) => !answer.text.includes(excludes))) &&
    (end.outcome !== 'success' || includes === undefined || text.includes(includes));
  return {
    id: one.id,
    model: answered.at(-1)?.model ?? null,
    outcome: end.outcome,
    endCode: end.endCode,
    expected: endCode,
    passed,
    turns,
    usage: sum(answered.map((answer) => answer.usage)),
  };
}

/** These cases of a set, one after another, each turn asked of `ask`. */
export async function runCases(
  set: CaseSet,
  provider: Results['provider'],
  cases: readonly AgentCase[],
  ask: Ask,
): Promise<Results> {
  const results: CaseResult[] = [];
  for (const one of cases) {
    // oxlint-disable-next-line no-await-in-loop -- one model, asked one case at a time
    results.push(await runCase(ask, one, provider));
  }
  const passed = results.filter((result) => result.passed).length;
  return {
    set: set.name,
    target: set.target,
    provider,
    passed,
    failed: results.length - passed,
    usage: sum(results.map((result) => result.usage)),
    cases: results,
  };
}

/** Every case of a set, one after another, on one replay fake. */
export async function runSet(set: CaseSet): Promise<Results> {
  const provider = await startReplayProvider();
  try {
    return await runCases(set, 'replay', set.cases, replayAsk(provider));
  } finally {
    await provider.close();
  }
}

/** A parsed file is a results file: the shape `runSet` writes. */
export const isResults = (value: unknown): value is Results =>
  typeof value === 'object' &&
  value !== null &&
  ['replay', 'chatgpt_plan'].includes(String((value as Partial<Results>).provider)) &&
  typeof (value as Partial<Results>).set === 'string' &&
  Array.isArray((value as Partial<Results>).cases);
