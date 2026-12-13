// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { chatOf } from '../../apps/model-agent/request-check.ts';
import { AGENT_TOOLS } from '../../packages/core-wire/src/index.ts';
import {
  CHATGPT_PLAN_PROVIDER,
  CHATGPT_PLAN_TIMEOUT_MS,
  CHATGPT_PLAN_ANSWER_BYTES,
  chatgptPlanTurnAdapter,
} from '../../packages/core-connectors/src/index.ts';

it('the M5 request check admits all seven offered tools and a bound Docs result', () => {
  const built = chatgptPlanTurnAdapter({
    tools: JSON.stringify(AGENT_TOOLS),
    turn: JSON.stringify([
      { role: 'user', text: '{"title":"Maintain Docs"}' },
      { role: 'assistant', text: '', toolCalls: [{ id: 'c1', name: 'docs.tree', args: {} }] },
      { role: 'tool', toolCallId: 'c1', text: '{"folders":[],"pages":[]}' },
    ]),
  });
  const request = {
    ...built,
    destination: CHATGPT_PLAN_PROVIDER,
    timeoutMs: CHATGPT_PLAN_TIMEOUT_MS,
    maxResponseBytes: CHATGPT_PLAN_ANSWER_BYTES,
  };
  expect(chatOf(request)).toEqual(request);
});
