// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { outcomeOf, type WritingWorld } from './writing-support.ts';

export function richDescriptionCases(world: () => WritingWorld): void {
  canonicalPersonDescription(world);
  refusedPersonDescription(world);
  unchangedLegacyDescription(world);
  plainDescriptionReads(world);
}

function canonicalPersonDescription(world: () => WritingWorld): void {
  it('canonicalises a person create and update and reports when its spelling changes', async () => {
    const w = world();
    const created = await executeCommand(w.db.app, w.alpha, w.writer.presented, 'api', {
      command: 'task.create',
      operationId: randomUUID(),
      fields: { title: 'Canonical description', description: '__Strong__\n\n* one\n* two\n' },
    });
    expect(isCommandRefusal(created)).toBe(false);
    if (isCommandRefusal(created)) return;
    expect(created.detail).toMatchObject({ normalised: true });
    if (created.recordId === null || created.revision === null)
      throw new Error('Create returned no task');
    const recordId = created.recordId;
    expect((await w.held(recordId))?.description).toBe('**Strong**\n\n- one\n- two');
    const updated = await w.write(
      w.alpha,
      w.writer,
      { recordId, revision: created.revision },
      { description: '_Emphasis_' },
    );
    expect(isCommandRefusal(updated)).toBe(false);
    if (isCommandRefusal(updated)) return;
    expect(updated.detail).toMatchObject({ normalised: true });
    expect((await w.held(recordId))?.description).toBe('*Emphasis*');
  });
}

function refusedPersonDescription(world: () => WritingWorld): void {
  it.each([
    ['unsafe link', '[bad](javascript:alert(1))'],
    ['description limit', 'x'.repeat(50_001)],
    ['list depth', '- one\n  - two\n    - three\n      - four'],
  ])(
    'refuses %s on person create and update without writing any task data',
    async (_label, description) => {
      const w = world();
      const [before] = await w.db.admin.execute<{ n: string }>(
        'select count(*)::text as n from public.records',
      );
      const created = await executeCommand(w.db.app, w.alpha, w.writer.presented, 'api', {
        command: 'task.create',
        operationId: randomUUID(),
        fields: { title: 'Refused description', description },
      });
      expect(outcomeOf(created)).toMatchObject({
        code: 'FIELD_VALUE_INVALID',
        names: ['description'],
      });
      const [after] = await w.db.admin.execute<{ n: string }>(
        'select count(*)::text as n from public.records',
      );
      expect(after?.n).toBe(before?.n);
      const task = await w.fresh(w.alpha, w.writer, 'Unchanged task', { description: 'Keep this' });
      const stored = await w.held(task.recordId);
      const refused = await w.write(w.alpha, w.writer, task, {
        title: 'Do not write this either',
        description,
      });
      expect(outcomeOf(refused)).toMatchObject({
        code: 'FIELD_VALUE_INVALID',
        names: ['description'],
      });
      expect(await w.held(task.recordId)).toStrictEqual(stored);
    },
  );
}

function unchangedLegacyDescription(world: () => WritingWorld): void {
  it('leaves an omitted legacy description and a raw agent brief byte-for-byte unchanged', async () => {
    const w = world();
    const task = await w.fresh(w.alpha, w.writer, 'Legacy text', {
      agent_brief: '__Raw brief__\n',
    });
    await w.db.admin.execute(
      "update public.records set data = jsonb_set(data, '{description}', to_jsonb($1::text)) where business_id = $2 and id = $3",
      ['__Legacy__\n', w.alpha, task.recordId],
    );
    const seeded = await w.held(task.recordId);
    const answer = await w.write(
      w.alpha,
      w.writer,
      { ...task, revision: Number(seeded?.revision) },
      { title: 'Renamed only' },
    );
    expect(outcomeOf(answer)).toStrictEqual({ applied: true });
    expect(await w.held(task.recordId)).toMatchObject({
      description: '__Legacy__\n',
      agent_brief: '__Raw brief__\n',
    });
  });
}

function plainDescriptionReads(world: () => WritingWorld): void {
  it('plain is optional, boolean, and formats authorised description and raw brief without writing', async () => {
    const w = world();
    const task = await w.fresh(w.alpha, w.writer, 'Plain read', {
      description: '**Strong**',
      agent_brief: '# Brief\n\n*Go*',
    });
    const read = (plain: unknown) =>
      executeRead(w.db.app, w.alpha, w.writer.presented, {
        read: 'task.read',
        recordId: task.recordId,
        plain,
      } as never);
    const defaultRead = await w.readAs(w.alpha, w.writer, task.recordId);
    expect(defaultRead).toMatchObject({
      task: { description: '**Strong**', agentBrief: '# Brief\n\n*Go*' },
    });
    expect(await read(false)).toEqual(defaultRead);
    expect(await read(true)).toMatchObject({
      task: { description: 'Strong', agentBrief: 'Brief\n\nGo' },
    });
    expect(await read('true')).toMatchObject({ code: 'FIELD_VALUE_INVALID', names: ['plain'] });
    expect(await w.held(task.recordId)).toMatchObject({
      description: '**Strong**',
      agent_brief: '# Brief\n\n*Go*',
      revision: String(task.revision),
    });
    const foreign = await executeRead(w.db.app, w.bravo, w.bravoWriter.presented, {
      read: 'task.read',
      recordId: task.recordId,
      plain: true,
    });
    expect(isCommandRefusal(foreign)).toBe(true);
    expect(JSON.stringify(foreign)).not.toContain('Strong');
  });
}
