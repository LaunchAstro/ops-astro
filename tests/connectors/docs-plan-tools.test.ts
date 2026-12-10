// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { AGENT_TOOLS } from '../../packages/core-wire/src/index.ts';
import {
  chatgptPlanTurnAdapter,
  readChatgptPlanTurnAnswer,
} from '../../packages/core-connectors/src/index.ts';
import { answerCallsKept, readTurn } from '../../packages/core-custody/src/broker-turn-read.ts';
import { completed } from '../custody/fixtures/plan-answer-world.ts';

const id = '00000000-0000-4000-8000-000000000001';
const read = (name: string, args: unknown) =>
  readChatgptPlanTurnAnswer(
    completed(
      [],
      [
        {
          type: 'function_call',
          id: 'fc_1',
          call_id: 'call_1',
          name: name.replaceAll('.', '_'),
          arguments: JSON.stringify(args),
          status: 'completed',
        },
      ],
    ),
  );

it('lists every worker tool in the strict plan catalogue', () => {
  const body = JSON.parse(
    chatgptPlanTurnAdapter({
      turn: JSON.stringify([{ role: 'user', text: 'task' }]),
      tools: JSON.stringify(AGENT_TOOLS),
    }).body,
  );
  expect(body.input).toHaveLength(1);
  expect(body.tools.map((tool: { name: string }) => tool.name)).toEqual(
    AGENT_TOOLS.map((name) => name.replaceAll('.', '_')),
  );
  for (const tool of body.tools) {
    expect(tool.strict).toBe(true);
    expect(tool.parameters.required).toEqual(Object.keys(tool.parameters.properties));
    expect(tool.parameters.additionalProperties).toBe(false);
  }
});
it.each([
  ['docs.tree', {}, true],
  ['docs.page', { pageId: id }, true],
  ['docs.page', { pageId: 1 }, false],
  ['docs.tree', { taskId: id }, false],
  ['docs.tree', { operationId: id }, false],
  ['docs.create_folder', { name: 'Notes' }, true],
  ['docs.create_folder', { name: '\u0000' }, false],
  ['docs.create_folder', { name: 'x'.repeat(121) }, false],
  ['docs.create_page', { folderId: id, title: 'Title', body: '' }, true],
  ['docs.create_page', { folderId: id, title: 'Title', body: '界'.repeat(6000) }, false],
  ['docs.update_page', { pageId: id, expectedVersion: 1, body: '' }, true],
  ['docs.update_page', { pageId: id, expectedVersion: '1', body: '' }, false],
  ['docs.update_page', { pageId: id, expectedVersion: 1 }, false],
] as const)('holds %s to the broker arguments', (name, args, expected) => {
  const turn = readTurn({
    turnOrdinal: 0,
    tools: AGENT_TOOLS,
    parts: [{ ref: 'task', taskId: id, revision: 1 }],
  });
  expect(turn && answerCallsKept(turn, [{ id: 'c1', name, args }])).toBe(expected);
  expect(read(name, args) !== undefined).toBe(expected);
});
it('normalises strict plan null optionals before the worker and broker see them', () => {
  expect(
    read('docs.create_folder', { name: 'Notes', parentId: null })?.toolCalls?.[0]?.args,
  ).toEqual({ name: 'Notes' });
  expect(
    read('docs.update_page', {
      pageId: id,
      expectedVersion: 1,
      title: null,
      body: '',
      folderId: null,
    })?.toolCalls?.[0]?.args,
  ).toEqual({ pageId: id, expectedVersion: 1, body: '' });
});
