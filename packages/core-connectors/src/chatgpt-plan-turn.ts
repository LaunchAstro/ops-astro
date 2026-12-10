// SPDX-License-Identifier: AGPL-3.0-only
//
// The agent's turn on the owner's ChatGPT plan (#2091). The broker binds a
// turn's parts to what it owns and hands this adapter two fields: `turn`,
// the bound messages in order, and `tools`, the catalogue names the turn
// offered. The adapter writes them as the plan's pinned Responses call
// through `chatgptPlanBody`, so the model agent's check on the M5 admits
// exactly these bytes:
//
// - the task, and each later user part, a `{ role: 'user' }` turn;
// - an answer's words a `{ role: 'assistant' }` turn, and each of its calls
//   a `function_call` under its id, its arguments in canonical JSON;
// - a tool result a `function_call_output` under the call it answers;
// - a system part, once #1904 binds definitions, the instructions; until
//   then the pinned ones stand.
//
// The tools the turn offered go to the plan as strict function tools, under
// the plan's name for each from one closed table: `task.read` is
// `task_read` and `live_correction.request` is `live_correction_request`. A
// name outside it, offered or in a call, sends no input. The answer's calls
// come back under the catalogue's names, each held to its tool's operands
// exactly as the broker holds them (`broker-turn-read.ts`); one out of shape
// makes the whole answer malformed.

import { canonicalPayload } from '../../core-digest/src/index.ts';
import {
  CHATGPT_PLAN_ANSWER_BYTES,
  CHATGPT_PLAN_DEFAULT_MODEL,
  CHATGPT_PLAN_PATH,
  CHATGPT_PLAN_PROVIDER,
  CHATGPT_PLAN_TIMEOUT_MS,
  chatgptPlanBody,
  readChatgptPlanAnswer,
  readChatgptPlanToolCalls,
  type PlanItem,
  type PlanTool,
  type PlanToolCall,
} from './chatgpt-plan.ts';
import type {
  AdapterRequest,
  ModelAnswer,
  ModelOperationDeclaration,
  ModelToolCall,
} from './operation.ts';
import { PLAN_AGENT_TOOLS as TOOLS, planToolOf, planArgumentsOf } from './plan-agent-tools.ts';
import { AGENT_TURN_KEY } from './replay-adapter.ts';

/** The instructions a turn goes under while no definition part is bound (#1904). */
export const AGENT_TURN_INSTRUCTIONS: string = [
  'You are working one task for this business in Ops Astro.',
  'The task is given as JSON. Work only on what it asks.',
  'Use only the tools you are offered, and answer in Australian English.',
].join('\n');

/** The catalogue's name for each of the plan's. */
const CATALOGUE: ReadonlyMap<string, string> = new Map(
  [...TOOLS].map(([name, { plan }]) => [plan, name]),
);

/** The broker's bounds on a call's arguments (`broker-turn-read.ts`) and the plan's on its ids. */
const CALL_ID = /^[A-Za-z0-9_-]{1,128}$/u;

type Message =
  | { readonly role: 'system' | 'user'; readonly text: string }
  | {
      readonly role: 'assistant';
      readonly text: string;
      readonly toolCalls: readonly ModelToolCall[];
    }
  | { readonly role: 'tool'; readonly toolCallId: string; readonly text: string };

/** The bound messages; the broker writes them, so anything else is no turn and sends no input. */
function messagesOf(text: string | undefined): readonly Message[] {
  try {
    const parsed: unknown = JSON.parse(text ?? '');
    return Array.isArray(parsed) ? (parsed as Message[]) : [];
  } catch {
    return [];
  }
}

/** The offered tools as the plan takes them, or undefined when one is outside the table. */
function toolsOf(text: string | undefined): readonly PlanTool[] | undefined {
  try {
    const names: unknown = JSON.parse(text ?? '[]');
    if (!Array.isArray(names)) return undefined;
    const tools = names.map((name) => TOOLS.get(String(name)));
    return tools.every((tool) => tool !== undefined)
      ? tools.map((tool) => planToolOf(tool))
      : undefined;
  } catch {
    return undefined;
  }
}

/** One bound message as the plan's input items; an answer's empty words send no assistant turn. */
function itemsOf(message: Message): readonly (PlanItem | undefined)[] {
  switch (message.role) {
    case 'user':
      return [{ role: 'user', content: message.text }];
    case 'assistant':
      return [
        ...(message.text === '' ? [] : [{ role: 'assistant' as const, content: message.text }]),
        ...message.toolCalls.map((call) => {
          const plan = TOOLS.get(call.name)?.plan;
          return plan === undefined
            ? undefined
            : {
                type: 'function_call' as const,
                call_id: call.id,
                name: plan,
                arguments: canonicalPayload(call.args),
              };
        }),
      ];
    case 'tool':
      return [{ type: 'function_call_output', call_id: message.toolCallId, output: message.text }];
    default:
      return [];
  }
}

/**
 * The adapter: the turn's messages as the pinned call on the plan's smaller
 * model, under a bound system part's words or the pinned instructions, with
 * the tools the turn offered. A malformed `turn`, or a tool outside the
 * table, sends no input, which the M5's check refuses.
 */
export function chatgptPlanTurnAdapter(
  values: Readonly<Record<string, string>>,
  _operationId?: string,
): AdapterRequest {
  const messages = messagesOf(values['turn']);
  const system = messages.find((message) => message.role === 'system');
  const tools = toolsOf(values['tools']);
  const items = messages.flatMap((message) => itemsOf(message));
  const input = tools !== undefined && items.every((item) => item !== undefined) ? items : [];
  return {
    path: CHATGPT_PLAN_PATH,
    method: 'POST',
    body: chatgptPlanBody({
      model: CHATGPT_PLAN_DEFAULT_MODEL,
      instructions: system?.text ?? AGENT_TURN_INSTRUCTIONS,
      input: input as PlanItem[],
      ...(tools === undefined || tools.length === 0 ? {} : { tools }),
    }),
  };
}

/** One of the plan's calls as the catalogue's, or undefined when it is out of shape. */
function callOf(call: PlanToolCall): ModelToolCall | undefined {
  const name = CATALOGUE.get(call.name);
  const tool = name === undefined ? undefined : TOOLS.get(name);
  if (name === undefined || tool === undefined || !CALL_ID.test(call.callId)) return undefined;
  const args = planArgumentsOf(call.arguments, tool);
  return args === undefined ? undefined : { id: call.callId, name, args };
}

/**
 * A turn's answer: the plan's words, and its calls under the catalogue's
 * names (none is an absent `toolCalls`). Any call out of shape, or two under
 * one id, makes the whole answer malformed.
 */
export function readChatgptPlanTurnAnswer(body: unknown): ModelAnswer | undefined {
  const answer = readChatgptPlanAnswer(body);
  const calls = readChatgptPlanToolCalls(body);
  if (answer === undefined || calls === undefined) return undefined;
  if (calls.length === 0) return answer;
  const toolCalls = calls.map((call) => callOf(call));
  const once = new Set(calls.map((call) => call.callId)).size === calls.length;
  return once && toolCalls.every((call) => call !== undefined)
    ? { ...answer, toolCalls }
    : undefined;
}

/**
 * The agent's turn on the owner's plan, under the plan's provider key so its
 * route stays the plan's and the owner-started rule names it. Unpriced, since
 * the plan is paid for, and once written every ending short of a completed
 * answer is held (#1929).
 */
export const CHATGPT_PLAN_TURN: ModelOperationDeclaration = {
  key: AGENT_TURN_KEY,
  provider: CHATGPT_PLAN_PROVIDER,
  destination: CHATGPT_PLAN_PROVIDER,
  fields: { turn: 'business_internal', tools: 'business_internal' },
  turn: true,
  answer: readChatgptPlanTurnAnswer,
  timeoutMs: CHATGPT_PLAN_TIMEOUT_MS,
  maxResponseBytes: CHATGPT_PLAN_ANSWER_BYTES,
  maximumMinor: 0,
  settlesAt: 'completed',
  nothingHappened: [],
  billed: false,
  concurrency: 1,
};
