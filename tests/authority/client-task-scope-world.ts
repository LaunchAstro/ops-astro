// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import {
  checkAuthority,
  type Subject,
  type ScopeRequest,
} from '../../packages/core-records/src/authority/grants.ts';
import { addClient, enrol, grantTo, type Member } from '../commands/fixture.ts';
import { timeWorld, type TimeWorld } from '../commands/time-world.ts';

export interface ClientTaskWorld extends TimeWorld {
  readonly client: string;
  readonly other: string;
  readonly task: string;
}

export async function clientTaskWorld(part: string): Promise<ClientTaskWorld> {
  const w = await timeWorld(part);
  const client = randomUUID();
  const other = randomUUID();
  await addClient(w.db.app, w.alpha, client, w.ada);
  await addClient(w.db.app, w.alpha, other, w.ada);
  await w.db.app.withBusiness(w.alpha, async (tx) => await grantTo(tx, w.ada, 'share'));
  const task = await clientTask(w, client);
  return { ...w, client, other, task };
}

export async function clientTask(w: TimeWorld, client: string): Promise<string> {
  const made = await w.as(w.alpha, w.ada, {
    command: 'task.create',
    fields: { title: 'Client scope proof' },
  });
  if (isCommandRefusal(made) || made.recordId === null) throw new Error('task create refused');
  const placed = await w.as(w.alpha, w.ada, {
    command: 'task.set_party',
    recordId: made.recordId,
    expectedRevision: made.revision,
    fields: { client },
  });
  if (isCommandRefusal(placed)) throw new Error(`client fixture refused ${placed.code}`);
  return made.recordId;
}

export async function scopedMember(w: ClientTaskWorld): Promise<{ member: Member; grant: string }> {
  const member = await enrol(w.db.app, w.alpha, 'client scoped staff');
  const grant = await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, member, 'write', undefined, false, 'time');
    return await grantTo(tx, member, 'read', { kind: 'party', id: w.client });
  });
  return { member, grant };
}

export const personSubjects = (member: Member): readonly Subject[] => [
  { kind: 'person', id: member.personId },
];
export const scopeRequest = (id: string): ScopeRequest => ({
  collection: 'task',
  action: 'read' as const,
  scope: { kind: 'record' as const, id },
});
export const reaches = async (
  w: ClientTaskWorld,
  subjects: readonly Subject[],
  id: string = w.task,
): Promise<boolean> =>
  await w.db.app.withBusiness(
    w.alpha,
    async (tx) => (await checkAuthority(tx, subjects, scopeRequest(id))).ok,
  );
