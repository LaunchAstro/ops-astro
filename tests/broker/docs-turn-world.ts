// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import {
  catalogue,
  REPLAY_COMPOSE,
  REPLAY_TURN,
} from '../../packages/core-connectors/src/index.ts';
import type { ModelBroker } from '../../packages/core-commands/src/commands/model-call.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { modelCallExecutor } from '../../packages/core-commands/src/commands/model-call.ts';
import { executeAgentCommand } from '../../packages/core-commands/src/commands/agent-envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { AGENT_TOOLS } from '../../packages/core-wire/src/index.ts';
import { agentRunner } from '../../apps/worker/agent-runner.ts';
import type { StepEnd } from '../../apps/worker/step-runner.ts';
import type { Call } from '../../apps/worker/agent-call.ts';
import { expectGrantableFixtures } from '../support/grantable-fixtures.ts';
import { grantTo } from '../commands/fixture.ts';
import {
  asAgent,
  asPerson,
  appliedDetail,
  liveWork,
  revisionOf,
  type Work,
} from '../runtime/schedules-harness.ts';
import { broker, LOCAL, s, world } from './broker-world.ts';

export const docsBroker = (): ModelBroker => ({
  ...broker,
  operations: catalogue([REPLAY_COMPOSE, REPLAY_TURN]),
  routes: [LOCAL],
  callLimit: 12,
});
export const replied = (text: string, toolCalls: readonly unknown[] = []): unknown => ({
  text,
  model: 'replay-1',
  usage: { input: 40, output: 30 },
  tool_calls: toolCalls,
});
export async function grantDocs(): Promise<void> {
  await s.db.app.withBusiness(s.business, async (tx) => {
    await grantTo(tx, s.decider, 'read', { kind: 'business', id: null }, false, 'docs');
    await grantTo(tx, s.decider, 'write', { kind: 'business', id: null }, false, 'docs');
  });
  await expectGrantableFixtures(s.db.admin);
}
export const workOf = async (): Promise<Work> => await liveWork(s, 'Maintain the handbook', 20_000);
export const credentialOf = (work: Work): string => String(work.picked['credential']);
export const operationOf = (work: Work, n: number = 1): string =>
  `docs:${String(work.picked['attemptId'])}:${n}`;
export const taskPart = async (work: Work): Promise<Record<string, unknown>> => ({
  ref: 'task',
  taskId: work.taskId,
  revision: await revisionOf(s, work.taskId),
});
export const answerPart = (detail: Readonly<Record<string, unknown>>): Record<string, unknown> => ({
  ref: 'answer',
  callId: detail['callId'],
  text: detail['text'],
  toolCalls: detail['toolCalls'],
});
export const refOf = (work: Work): Record<string, unknown> => ({
  ref: 'docs',
  operationId: operationOf(work),
  toolCallId: 'c1',
});
export const turnBody = (
  work: Work,
  turnOrdinal: number,
  parts: readonly unknown[],
): Record<string, unknown> => ({
  command: 'model.call',
  operationId: randomUUID(),
  leaseId: work.picked['leaseId'],
  fence: work.picked['fence'],
  operation: REPLAY_TURN.key,
  kind: 'turn',
  turnOrdinal,
  tools: AGENT_TOOLS,
  parts,
});
export const model = async (
  work: Work,
  turnOrdinal: number,
  parts: readonly unknown[],
  with_: ModelBroker = docsBroker(),
): Promise<CommandResult> =>
  await modelCallExecutor(with_)(
    s.db.app,
    s.business,
    s.agent,
    credentialOf(work),
    turnBody(work, turnOrdinal, parts) as never,
  );
export const command = async (
  work: Work,
  name: string,
  args: Readonly<Record<string, unknown>>,
  operationId: string = operationOf(work),
): Promise<CommandResult> =>
  await asAgent(
    s,
    { command: name, ...args, taskId: work.taskId, operationId },
    credentialOf(work),
  );
const person = async (body: Readonly<Record<string, unknown>>) =>
  appliedDetail(await asPerson(s, { operationId: randomUUID(), ...body }), 'seed Docs');
export async function page(): Promise<{ folderId: string; pageId: string }> {
  const folder = await person({ command: 'docs.create_folder', name: `Handbook ${randomUUID()}` });
  const created = await person({
    command: 'docs.create_page',
    folderId: folder['folderId'],
    title: 'Guide',
    body: 'BROKER_DOCS_MARK',
  });
  return { folderId: String(folder['folderId']), pageId: String(created['pageId']) };
}
export async function readyRead(
  name: string = 'docs.page',
  args?: Readonly<Record<string, unknown>>,
): Promise<{
  work: Work;
  seeded: { folderId: string; pageId: string };
  first: Readonly<Record<string, unknown>>;
  parts: readonly Record<string, unknown>[];
}> {
  const work = await workOf();
  const seeded = await page();
  const operands = args ?? { pageId: seeded.pageId };
  world.provider.script([replied('', [{ id: 'c1', name, args: operands }])]);
  const first = appliedDetail(await model(work, 0, [await taskPart(work)]), 'first turn');
  expect(first['state']).toBe('settled');
  const receipt = await command(work, name, operands);
  expect(isCommandRefusal(receipt) ? receipt.code : 'applied').toBe('applied');
  return { work, seeded, first, parts: [await taskPart(work), answerPart(first), refOf(work)] };
}
export function bridge(work: Work, beforeModel?: () => void): Call {
  return async (verb, body) => {
    const request = { operationId: randomUUID(), command: verb, ...body };
    if (verb === 'model.call') beforeModel?.();
    const result =
      verb === 'model.call'
        ? await modelCallExecutor(docsBroker())(
            s.db.app,
            s.business,
            s.agent,
            credentialOf(work),
            request as never,
          )
        : await executeAgentCommand(
            s.db.app,
            s.business,
            s.agent,
            credentialOf(work),
            request as never,
          );
    return isCommandRefusal(result)
      ? { refused: { code: result.code, names: result.names } }
      : { body: { ...result }, detail: { ...result.detail } };
  };
}

export async function runDocs(
  work: Work,
): Promise<{ result: StepEnd; sent: readonly { verb: string; body: object }[]; pageId: string }> {
  const sent: { verb: string; body: object }[] = [];
  let folderId = '';
  let pageId = '';
  let turns = 0;
  const call = bridge(work, () => {
    const next = [
      { name: 'docs.create_folder', args: { name: 'Run notes' } },
      { name: 'docs.create_page', args: { folderId, title: 'Run note', body: 'RUN_DOCS_MARK' } },
      { name: 'docs.tree', args: {} },
      { name: 'docs.page', args: { pageId } },
      {
        name: 'docs.update_page',
        args: { pageId, expectedVersion: 1, body: 'Revised RUN_DOCS_MARK' },
      },
    ][turns];
    turns += 1;
    world.provider.script([
      replied(
        next === undefined ? 'Finished.' : '',
        next === undefined ? [] : [{ id: `c${turns}`, ...next }],
      ),
    ]);
  });
  const result = await agentRunner({ operation: 'model.replay_turn' }).compute({
    phase: 'compute',
    taskId: work.taskId,
    attemptId: String(work.picked['attemptId']),
    lease: { leaseId: work.picked['leaseId'], fence: work.picked['fence'] },
    call: async (verb, body) => {
      sent.push({ verb, body });
      const answer = await call(verb, body);
      if ('body' in answer) {
        if (verb === 'docs.create_folder') folderId = String(answer.detail['folderId']);
        if (verb === 'docs.create_page') pageId = String(answer.detail['pageId']);
      }
      return answer;
    },
  });

  return { result, sent, pageId };
}
