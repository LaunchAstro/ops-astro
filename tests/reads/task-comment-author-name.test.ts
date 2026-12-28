// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: #2593: task.read's comments name their author by the rule the history names an actor by: a note by someone who has only commented is named to a member; a former member's note is named to no one; a client-role reader and an agent are sent the client message but never the author's name; another business's reader is refused and sent nothing of the task's notes
//
// #2593: `task.read`'s comments name their author, by the rule the history
// already names an actor by (`isNamed` in `reads/actor-names.ts`): a person
// with an active internal membership here, to an internal reader. Proved
// against a real database at the task read: a note by someone who has done
// nothing else on the task is named to a member; a reader with no person
// access (a client's person, an agent) is never sent the name; a former
// member's note is named to no one; another business's reader sees nothing.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertBusiness } from '../identity/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { enrol, grantTo, installSpine, type Member } from '../commands/fixture.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import type { BusinessId } from '../../packages/core-records/src/index.ts';
import {
  agentWorld,
  detailOf,
  type AgentWorld,
  type Decider,
  type PickedUp,
} from '../commands/agent-fixture.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn(
    'task-comment-author-name: DATABASE_URL is unset, so nothing below ran and nothing is proved.',
  );
}

type Body = Readonly<Record<string, unknown>>;

const COMMENTER = `Quill Commenter ${randomUUID().slice(0, 6)}`;
const FORMER = `Former Member ${randomUUID().slice(0, 6)}`;

let world: AgentWorld;
let owner: Decider;
let commenter: Member;
let former: Member;
let client: Member;
let bravoReader: Member;
let bravo = '' as BusinessId;
let picked: PickedUp;
let task = '';
const bodies = { note: '', client: '', former: '' };

const revision = async (recordId: string): Promise<number> => {
  const rows = await world.db.admin.execute<{ readonly revision: string }>(
    `select revision::text as revision from public.records where id = $1`,
    [recordId],
  );
  return Number(rows[0]?.revision);
};

const as = async (member: Member, body: Body): Promise<string> => {
  const answer = await executeCommand(world.db.app, world.business, member.presented, 'api', {
    operationId: randomUUID(),
    ...body,
  } as never);
  if (isCommandRefusal(answer)) {
    throw new Error(`${String(body['command'])} refused ${answer.code}`);
  }
  return String((answer as { readonly recordId?: unknown }).recordId ?? '');
};

const comment = async (
  by: Member,
  recordId: string,
  audience: 'internal' | 'client',
  text: string,
): Promise<void> => {
  await as(by, {
    command: 'task.comment',
    recordId,
    expectedRevision: await revision(recordId),
    body: text,
    audience,
  });
};

const read = async (member: Member, business: string, recordId: string) =>
  await executeRead(world.db.app, business, member.presented, { read: 'task.read', recordId });

/** Each comment's body and the author name it carries, as `reader` is sent them. */
const namesFor = async (reader: Member, recordId: string) => {
  const answer = await read(reader, world.business, recordId);
  if (isCommandRefusal(answer) || !('task' in answer)) throw new Error('task not answered');
  return {
    answer,
    names: answer.task.comments.map((one) => {
      const row = one as unknown as Readonly<Record<string, unknown>>;
      return [row['body'], row['authorName']];
    }),
  };
};

async function seed(): Promise<void> {
  world = await agentWorld('tca', `author-${randomUUID().slice(0, 8)}`);
  owner = await world.decider('comment-owner');
  commenter = await enrol(world.db.app, world.business, COMMENTER);
  former = await enrol(world.db.app, world.business, FORMER);
  client = await enrol(world.db.app, world.business, 'client-reader');
  task = await as(owner, { command: 'task.create', fields: { title: 'a task with notes' } });
  picked = await world.pickUp(owner, 'an agent’s task with a note');
  await world.db.app.withBusiness(world.business, async (tx) => {
    for (const member of [commenter, former]) {
      for (const action of ['read', 'comment'] as const) {
        // eslint-disable-next-line no-await-in-loop -- one statement at a time
        await grantTo(tx, member, action);
      }
    }
    await grantTo(tx, client, 'read', { kind: 'record', id: task });
    await tx.query(`update public.memberships set role_key = 'client' where person_id = $1`, [
      client.personId,
    ]);
  });
  bodies.note = `internal note ${randomUUID()}`;
  bodies.client = `client message ${randomUUID()}`;
  bodies.former = `former note ${randomUUID()}`;
  await comment(commenter, task, 'internal', bodies.note);
  await comment(commenter, task, 'client', bodies.client);
  await comment(commenter, picked.taskId, 'client', bodies.client);
  await comment(former, task, 'internal', bodies.former);
  await world.db.app.withBusiness(world.business, async (tx) => {
    await tx.query(
      `update public.memberships set active = false, ended_at = now() where person_id = $1`,
      [former.personId],
    );
  });
  bravo = (await insertBusiness(world.db.app, `bravo-${randomUUID().slice(0, 8)}`)) as BusinessId;
  await installSpine(world.db.app, bravo);
  bravoReader = await enrol(world.db.app, bravo, 'bravo-reader');
  await world.db.app.withBusiness(bravo, async (tx) => {
    await grantTo(tx, bravoReader, 'read');
  });
}

beforeAll(async () => {
  if (serverUrl !== undefined) await seed();
}, 240_000);

afterAll(async () => {
  await world?.drop();
});

describe.skipIf(serverUrl === undefined)('a note names its author at the task read', () => {
  it('a member is told the name of someone who has only commented on the task', async () => {
    const { answer, names } = await namesFor(owner, task);
    // The commenter did nothing else here: the history never names them.
    expect(JSON.stringify(answer.task.history)).not.toContain(COMMENTER);
    expect(names).toContainEqual([bodies.note, COMMENTER]);
    expect(names).toContainEqual([bodies.client, COMMENTER]);
  });

  it('a former member’s note is named to no one, as the history names no former member', async () => {
    const { names } = await namesFor(owner, task);
    expect(names).toContainEqual([bodies.former, null]);
  });
});

describe.skipIf(serverUrl === undefined)('a note’s author is named to no one else', () => {
  it('a client’s person, with no person access, is sent the note but never its author’s name', async () => {
    const answer = await read(client, world.business, task);
    expect(isCommandRefusal(answer) ? answer.code : 'answered').toBe('answered');
    const sent = JSON.stringify(answer);
    expect(sent).toContain(bodies.client);
    expect(sent).not.toContain(bodies.note);
    expect(sent).not.toContain(COMMENTER);
    expect(sent).not.toContain(FORMER);
    expect(sent).not.toMatch(/"authorName":"/u);
  });

  it('an agent, read as an outside reader, is never sent the author’s name', async () => {
    const own = await world.asAgent(
      { command: 'task.read', operationId: randomUUID(), recordId: picked.taskId },
      picked.credential,
    );
    expect(Object.keys(detailOf(own))).toContain('task');
    const sent = JSON.stringify(own);
    expect(sent).toContain(bodies.client);
    expect(sent).not.toContain(COMMENTER);
    expect(sent).not.toMatch(/"authorName":"/u);
  });

  it('another business’s reader: the task is not found and nothing of its notes is sent', async () => {
    // Asked in its own business by this task's id, and at this business's address.
    const own = await read(bravoReader, bravo, task);
    expect(isCommandRefusal(own) ? own.code : 'answered').toBe('NOT_FOUND');
    const across = await read(bravoReader, world.business, task);
    for (const one of [own, across]) {
      expect(isCommandRefusal(one) ? 'refused' : 'answered').toBe('refused');
      const sent = JSON.stringify(one);
      expect(sent).not.toContain(COMMENTER);
      expect(sent).not.toContain(bodies.note);
      expect(sent).not.toContain(bodies.client);
    }
  });
});
