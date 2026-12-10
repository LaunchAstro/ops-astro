// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { AGENT_TOOLS } from '../../packages/core-wire/src/index.ts';
import {
  answerCallsKept,
  readTurn,
  toolsKept,
} from '../../packages/core-custody/src/broker-turn-read.ts';

const taskId = '00000000-0000-4000-8000-000000000001';
const pageId = '00000000-0000-4000-8000-000000000002';
const valid = [
  ['docs.tree', { taskId }],
  ['docs.page', { taskId, pageId }],
  ['docs.create_folder', { taskId, name: 'Notes' }],
  ['docs.create_folder', { taskId, name: 'Notes', parentId: null }],
  ['docs.create_page', { taskId, folderId: pageId, title: 'Note', body: '' }],
  ['docs.update_page', { taskId, pageId, expectedVersion: 1, body: '' }],
  ['docs.update_page', { taskId, pageId, expectedVersion: 2, folderId: pageId }],
] as const;
const first = () => {
  const turn = readTurn({
    turnOrdinal: 0,
    tools: AGENT_TOOLS,
    parts: [{ ref: 'task', taskId, revision: 1 }],
  });
  if (turn === undefined) throw new Error('first turn malformed');
  return turn;
};
const kept = (name: string, args: Readonly<Record<string, unknown>>) =>
  answerCallsKept(first(), [{ id: 'c1', name, args }]);

describe('Docs tool arguments', () => {
  it.each(valid)('offers and accepts %s with its typed operands', (name, args) => {
    expect(AGENT_TOOLS).toContain(name);
    expect(kept(name, args)).toBe(true);
  });
  it.each([
    ['docs.tree', { taskId, extra: true }],
    ['docs.page', { taskId, pageId: 2 }],
    ['docs.create_folder', { taskId, name: '' }],
    ['docs.create_folder', { taskId, name: 'Notes', parentId: 2 }],
    ['docs.create_page', { taskId, folderId: pageId, title: 'Note', body: null }],
    ['docs.create_page', { taskId, folderId: pageId, title: 'Note', body: '界'.repeat(6000) }],
    ['docs.update_page', { taskId, pageId, expectedVersion: '1', body: 'x' }],
    ['docs.update_page', { taskId, pageId, expectedVersion: 0, body: 'x' }],
    ['docs.update_page', { taskId, pageId, expectedVersion: 1.5, body: 'x' }],
    ['docs.update_page', { taskId, pageId, expectedVersion: 1 }],
    ['docs.update_page', { taskId, pageId, expectedVersion: 1, title: null }],
  ])('refuses %s operands outside its schema', (name, args) =>
    expect(kept(name, args)).toBe(false),
  );
  it('carries a Docs receipt only after its own tool call, once, with no worker content', () => {
    const call = { id: 'c1', name: 'docs.page', args: { taskId, pageId } };
    const parts = [
      { ref: 'task', taskId, revision: 1 },
      { ref: 'answer', callId: 'a1', text: '', toolCalls: [call] },
      { ref: 'docs', operationId: 'docs:attempt:1', toolCallId: 'c1' },
    ];
    const turn = readTurn({ turnOrdinal: 1, tools: AGENT_TOOLS, parts });
    expect(turn && toolsKept(turn)).toBe(true);
    expect(
      readTurn({ turnOrdinal: 1, tools: AGENT_TOOLS, parts: [...parts, parts[2]] }),
    ).toBeUndefined();
    expect(
      readTurn({ turnOrdinal: 1, tools: AGENT_TOOLS, parts: [parts[0], parts[2], parts[1]] }),
    ).toBeUndefined();
    expect(
      readTurn({
        turnOrdinal: 1,
        tools: AGENT_TOOLS,
        parts: [...parts.slice(0, 2), { ...parts[2], content: 'forged' }],
      }),
    ).toBeUndefined();
  });
});
