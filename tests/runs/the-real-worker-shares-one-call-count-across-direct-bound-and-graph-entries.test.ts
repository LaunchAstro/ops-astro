// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: direct, bound and graph entries on one real worker share the broker call limit
// Exercise M3 through the worker's real call port and broker as well as the graph.
import { expect, it, vi } from 'vitest';
import { agentRunner } from '../../apps/worker/agent-runner.ts';
import { REPLAY_TURN } from '../../packages/core-connectors/src/index.ts';
import { AGENT_MODEL_CALL_LIMIT } from '../../packages/core-wire/src/index.ts';
import { agentBroker, replied } from './agent-draft-world.ts';
import { acceptedPlan } from './compute-seam-world.ts';
import { named, noDatabase, outcomesOf, shapeOf, useStopWorld, world } from './run-stop-world.ts';

const entered = vi.hoisted(() => [] as string[]);
vi.mock('langchain', async (load) => {
  const real = await load<typeof import('langchain')>();
  return {
    ...real,
    createAgent: (...args: Parameters<typeof real.createAgent>) => {
      const graph = real.createAgent(...args);
      const model = args[0]
        .model as import('../../packages/core-agent/src/model.ts').OpsAstroChatModel;
      const invoke = graph.invoke.bind(graph);
      graph.invoke = async (...input: Parameters<typeof graph.invoke>) => {
        const messages = input[0].messages;
        await model.invoke(messages);
        entered.push('direct');
        await model.bindTools(args[0].tools ?? []).invoke(messages);
        entered.push('bound');
        await model.withConfig({}).invoke(messages);
        entered.push('configured');
        return await invoke(...input);
      };
      return graph;
    },
  };
});

useStopWorld('aw12realm3');
it.skipIf(noDatabase)(
  "direct and bound model entries share the real worker's broker call limit with the graph",
  async () => {
    const seam = await acceptedPlan(
      'M3 real worker',
      agentRunner({ operation: REPLAY_TURN.key }),
      agentBroker(),
    );
    world.provider.script(
      Array.from({ length: AGENT_MODEL_CALL_LIMIT }, (_, index) =>
        index < 3
          ? replied('Direct model answer.')
          : replied('Read again.', [
              { id: `read_${index}`, name: 'task.read', args: { taskId: seam.taskId } },
            ]),
      ),
    );
    const before = world.provider.seen.length;
    expect(await seam.worker.applyOnce(seam.taskId)).toEqual({
      ended: { taskId: seam.taskId, outcome: 'call_limit', endCode: 'CALL_LIMIT_REACHED' },
    });
    expect(shapeOf(await outcomesOf(seam.work()))).toEqual([
      named('call_limit', 'CALL_LIMIT_REACHED'),
    ]);
    expect(entered).toEqual(['direct', 'bound', 'configured']);
    expect(world.provider.seen.length - before).toBe(AGENT_MODEL_CALL_LIMIT);
    expect(
      seam.log.filter((sent) => sent.verb === 'model.call').map((sent) => sent.body['turnOrdinal']),
    ).toEqual(Array.from({ length: AGENT_MODEL_CALL_LIMIT }, (_, index) => index));
    expect(
      seam.log.filter((sent) => sent.verb === 'task.handback' || sent.verb === 'task.comment'),
    ).toEqual([]);
  },
  120_000,
);
