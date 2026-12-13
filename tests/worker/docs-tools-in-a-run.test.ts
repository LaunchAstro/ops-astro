// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { agentRunner } from '../../apps/worker/agent-runner.ts';
import type { Answered, Call } from '../../apps/worker/agent-call.ts';

const TASK = '00000000-0000-4000-8000-000000000001';
const FOREIGN = '00000000-0000-4000-8000-000000000002';
const ATTEMPT = '00000000-0000-4000-8000-000000000003';
const commands = [
  ['docs.create_folder', { name: 'Notes' }, { folderId: 'folder-1' }],
  [
    'docs.create_page',
    { folderId: 'folder-1', title: 'Note', body: 'Draft' },
    { pageId: 'page-1', version: 1 },
  ],
  ['docs.tree', {}, { folders: [], pages: [] }],
  ['docs.page', { pageId: 'page-1' }, { document: { id: 'page-1', body: 'BROKER_ONLY_PAGE' } }],
  [
    'docs.update_page',
    { pageId: 'page-1', expectedVersion: 1, body: 'Revised' },
    { pageId: 'page-1', version: 2 },
  ],
] as const;
const answered = (detail: Record<string, unknown>): Promise<Answered> =>
  Promise.resolve({ body: { detail }, detail });

it('runs each Docs tool as its own command on the run task and carries receipts without page bytes', async () => {
  const sent: { verb: string; body: Record<string, unknown> }[] = [];
  let turns = 0;
  const call: Call = (verb, body) => {
    const input = body as Record<string, unknown>;
    sent.push({ verb, body: input });
    if (verb === 'task.read') return answered({ task: { revision: 1 } });
    if (verb === 'model.call') {
      const current = commands[turns];
      turns += 1;
      return answered({
        callId: `answer-${turns}`,
        text: '',
        toolCalls:
          current === undefined
            ? []
            : [{ id: `tool-${turns}`, name: current[0], args: { ...current[1], taskId: FOREIGN } }],
      });
    }
    const command = commands.find(([name]) => name === verb);
    return answered({ ...command?.[2] });
  };
  const result = await agentRunner({ operation: 'model.replay_turn' }).compute({
    phase: 'compute',
    taskId: TASK,
    attemptId: ATTEMPT,
    lease: { leaseId: 'lease', fence: 1 },
    call,
  });
  expect(result).toEqual({ outcome: 'success', endCode: 'COMPLETED' });
  const docs = sent.filter(({ verb }) => verb.startsWith('docs.'));
  expect(docs.map(({ verb }) => verb)).toEqual(commands.map(([name]) => name));
  expect(docs.every(({ body }) => body['taskId'] === TASK)).toBe(true);
  expect(new Set(docs.map(({ body }) => body['operationId'])).size).toBe(5);
  for (const { body } of docs) expect(String(body['operationId'])).toContain(ATTEMPT);
  const last = sent.findLast(({ verb }) => verb === 'model.call')?.body;
  expect(last?.['turnOrdinal']).toBe(5);
  const refs = ((last?.['parts'] ?? []) as { ref: string }[]).filter(({ ref }) => ref === 'docs');
  expect(refs).toEqual(
    docs.map(({ body }, index) => ({
      ref: 'docs',
      operationId: body['operationId'],
      toolCallId: `tool-${index + 1}`,
    })),
  );
  expect(JSON.stringify(last)).not.toContain('BROKER_ONLY_PAGE');
});

it('ends at the existing call limit while repeatedly asking for a Docs tool', async () => {
  let turns = 0;
  const call: Call = (verb) => {
    if (verb === 'task.read') return answered({ task: { revision: 1 } });
    if (verb === 'model.call') {
      turns += 1;
      return answered({
        callId: `answer-${turns}`,
        text: '',
        toolCalls: [{ id: `tool-${turns}`, name: 'docs.tree', args: { taskId: TASK } }],
      });
    }
    return answered({ folders: [], pages: [] });
  };
  const result = await agentRunner({ operation: 'model.replay_turn' }).compute({
    phase: 'compute',
    taskId: TASK,
    attemptId: ATTEMPT,
    lease: { leaseId: 'lease', fence: 1 },
    call,
  });
  expect(result).toEqual({ outcome: 'call_limit', endCode: 'CALL_LIMIT_REACHED' });
  expect(turns).toBe(12);
});
