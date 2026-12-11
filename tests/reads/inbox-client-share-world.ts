// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { issueGrant } from '../../packages/core-records/src/authority/grants.ts';
import { raiseInboxItem } from '../../packages/core-records/src/index.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import type { ClearingWorld } from '../commands/inbox-clearing-world.ts';
import { tokenFor } from '../api/fixture.ts';

export interface ClientInboxFixture {
  readonly reader: Member;
  readonly client: string;
  readonly task: { readonly id: string; readonly rev: number };
  readonly factId: string;
  readonly item: string;
  readonly token: string;
}

/** An own inbox item whose recipient holds client identity, without a task share. */
export async function clientInboxFixture(
  w: ClearingWorld,
  role = 'external',
  actorGrant = false,
): Promise<ClientInboxFixture> {
  const client = randomUUID();
  const reader = await enrol(w.fixture.db.app, w.fixture.business, 'Client inbox reader');
  const task = await w.task('Unshared inbox marker', client);
  const factId = randomUUID();
  await w.fixture.db.admin.execute(
    'update public.memberships set role_key = $2 where person_id = $1',
    [reader.personId, role],
  );
  const item = await w.fixture.db.app.withBusiness(w.fixture.business, async (tx) => {
    const granted = await issueGrant(tx, [], {
      subject: {
        kind: actorGrant ? 'actor' : 'person',
        id: actorGrant ? reader.actorId : reader.personId,
      },
      collection: 'task',
      action: 'read',
      scope: { kind: 'party', id: client },
      parentGrantId: null,
      grantedByActorId: w.fixture.member.actorId,
    });
    expect(granted.ok).toBe(true);
    await grantTo(tx, reader, 'read', undefined, false, 'operations');
    return await raiseInboxItem(tx, {
      recipientPersonId: reader.personId,
      subjectRecordId: task.id,
      reason: 'mention',
      fact: { kind: 'record', id: factId },
    });
  });
  return { reader, client, task, factId, item, token: await tokenFor(reader.presented.subject) };
}
