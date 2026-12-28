// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Tag archive (#2209): tag.archive and tag.unarchive under the new tag:manage key hide a tag from tag.list and bring it back, audited; no task takes an archived tag while one carrying it can drop it; a new tag of an archived tag's name is refused; an add racing an archive waits on the tag row and is refused; tag:write alone, task keys only, tag:manage held at one client and another business are refused and change nothing.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// A tag archived and brought back (#2209): `tag.archive` takes a tag of this
// business off `tag.list`, the vocabulary the tag field picks from, and no
// task takes it while it is archived; `tag.unarchive` undoes both. A task
// that already carries the tag keeps it, and it can still be taken off. Both
// are tracked actions under the new `tag:manage` key on the business, never
// an agent's (the agent crossing is in `task-tags-isolation.test.ts`).
//
// Ada holds `tag:write` and `tag:manage` on alpha; Noah holds `tag:write`
// only, and is given `tag:manage` at one client by the test that needs it;
// the bravo owner holds both on bravo. Every name below is made up.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { COMMAND_SURFACE } from '../../packages/core-wire/src/surface.ts';
import { GRANTABLE_KEYS, isGrantableKey } from '../../packages/core-wire/src/permission-keys.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { addTaskTag, archiveTag } from '../../packages/core-records/src/tasks/tags.ts';
import { connect } from '../../packages/core-records/src/tenancy/database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { grantTo, type Member } from './fixture.ts';
import { WHOLE, outcomeOf, timeWorld, type TimeWorld } from './time-world.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn('tag-archive: DATABASE_URL is unset, so nothing below ran and nothing is proved.');
}

let w: TimeWorld;
const live = describe.skipIf(serverUrl === undefined);

beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await timeWorld('tga');
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, w.ada, 'write', WHOLE, false, 'tag');
    await grantTo(tx, w.ada, 'manage', WHOLE, false, 'tag');
    await grantTo(tx, w.noah, 'write', WHOLE, false, 'tag');
  });
  await w.db.app.withBusiness(w.bravo, async (tx) => {
    await grantTo(tx, w.bravoOwner, 'write', WHOLE, false, 'tag');
    await grantTo(tx, w.bravoOwner, 'manage', WHOLE, false, 'tag');
  });
}, 180_000);

afterAll(async () => {
  await w?.db.drop();
});

const run = async (member: Member, body: Record<string, unknown>) =>
  await w.as(w.alpha, member, body);

const tagIdOf = (answer: CommandResult): string => {
  if (isCommandRefusal(answer)) throw new Error(`refused ${answer.code}`);
  return String((answer.detail as { tagId?: unknown }).tagId);
};

const newTag = async (name: string): Promise<string> =>
  tagIdOf(await run(w.ada, { command: 'tag.create', name }));

async function vocabulary(member: Member = w.ada): Promise<string[]> {
  const read = await executeRead(w.db.app, w.alpha, member.presented, {
    read: 'tag.list',
  } as never);
  if (isCommandRefusal(read)) throw new Error(`tag.list refused ${read.code}`);
  return (read as unknown as { tags: { id: string; name: string }[] }).tags.map((tag) => tag.name);
}

async function tagsOn(taskId: string): Promise<string[]> {
  const read = await executeRead(w.db.app, w.alpha, w.ada.presented, {
    read: 'task.read',
    recordId: taskId,
  });
  if (isCommandRefusal(read) || !('task' in read)) throw new Error('task.read refused');
  return (read.task as unknown as { tags: { name: string }[] }).tags.map((tag) => tag.name);
}

/** Every tag row of alpha, archived or not, as the database holds it. */
const tagRows = async () =>
  await w.db.admin.execute<{ id: string; archived_at: Date | null; by: string | null }>(
    `select id, archived_at, archived_by_actor_id::text as by from public.tags
      where business_id = $1 order by id`,
    [w.alpha],
  );

const row = (name: string) => {
  const found = COMMAND_SURFACE.find((each) => each.name === name);
  return [found?.kind, found?.collection, found?.action, found?.authorisedOn, found?.agent];
};

describe('tag archive is declared under a new tag:manage key', () => {
  it('tag.archive and tag.unarchive are tag:manage on the business, never an agent’s', () => {
    expect(row('tag.archive')).toStrictEqual(['write', 'tag', 'manage', 'business', 'never']);
    expect(row('tag.unarchive')).toStrictEqual(['write', 'tag', 'manage', 'business', 'never']);
  });

  it('tag:manage is a key a grant may carry, beside tag:write', () => {
    expect(isGrantableKey('tag', 'manage')).toBe(true);
    expect(GRANTABLE_KEYS.filter((key) => key.startsWith('tag:'))).toStrictEqual([
      'tag:manage',
      'tag:write',
    ]);
  });
});

live('a tag archived and brought back', () => {
  it('an archived tag leaves tag.list, a task carrying it keeps it, and unarchive brings it back', async () => {
    const tag = await newTag('Archive me');
    const task = await w.fresh(w.alpha, w.ada, 'carries it');
    await run(w.ada, { command: 'task.add_tag', recordId: task, tagId: tag });
    const done = await run(w.ada, { command: 'tag.archive', tagId: tag });
    expect(outcomeOf(done)).toStrictEqual({ applied: true });
    expect(isCommandRefusal(done) ? null : done.detail).toStrictEqual({ tagId: tag });
    expect(await vocabulary()).not.toContain('Archive me');
    expect(await vocabulary(w.noah)).not.toContain('Archive me');
    expect(await tagsOn(task)).toStrictEqual(['Archive me']);
    const back = await run(w.ada, { command: 'tag.unarchive', tagId: tag });
    expect(outcomeOf(back)).toStrictEqual({ applied: true });
    expect(await vocabulary()).toContain('Archive me');
    const stored = (await tagRows()).find((each) => each.id === tag);
    expect([stored?.archived_at, stored?.by]).toStrictEqual([null, null]);
  });

  it('no task takes an archived tag, and a task carrying it can still drop it', async () => {
    const tag = await newTag('Set aside');
    const carrying = await w.fresh(w.alpha, w.ada, 'already tagged');
    await run(w.ada, { command: 'task.add_tag', recordId: carrying, tagId: tag });
    await run(w.ada, { command: 'tag.archive', tagId: tag });
    const other = await w.fresh(w.alpha, w.ada, 'not tagged');
    const added = await run(w.ada, { command: 'task.add_tag', recordId: other, tagId: tag });
    expect(outcomeOf(added)).toStrictEqual({ code: 'TAG_ARCHIVED', names: ['tagId'] });
    expect(await tagsOn(other)).toStrictEqual([]);
    const dropped = await run(w.ada, {
      command: 'task.remove_tag',
      recordId: carrying,
      tagId: tag,
    });
    expect(outcomeOf(dropped)).toStrictEqual({ applied: true });
    expect(await tagsOn(carrying)).toStrictEqual([]);
  });

  it('a new tag with an archived tag’s name, in any case, is refused and says it is archived', async () => {
    await run(w.ada, { command: 'tag.archive', tagId: await newTag('Old Name') });
    const again = await run(w.noah, { command: 'tag.create', name: 'old name' });
    expect(outcomeOf(again)).toStrictEqual({ code: 'UNIQUE_VALUE_TAKEN', names: ['name'] });
    expect(JSON.stringify(again)).toContain('archived');
    expect(await vocabulary()).not.toContain('old name');
  });

  it('archiving twice, unarchiving a live tag, or naming no tag of this business is refused by name', async () => {
    const tag = await newTag('Twice');
    expect(outcomeOf(await run(w.ada, { command: 'tag.unarchive', tagId: tag }))).toStrictEqual({
      code: 'TAG_NOT_ARCHIVED',
      names: ['tagId'],
    });
    await run(w.ada, { command: 'tag.archive', tagId: tag });
    expect(outcomeOf(await run(w.ada, { command: 'tag.archive', tagId: tag }))).toStrictEqual({
      code: 'TAG_ARCHIVED',
      names: ['tagId'],
    });
    for (const command of ['tag.archive', 'tag.unarchive']) {
      // eslint-disable-next-line no-await-in-loop -- each refusal checked on its own
      const missing = await run(w.ada, { command, tagId: randomUUID() });
      expect(outcomeOf(missing), command).toStrictEqual({ code: 'NOT_FOUND', names: ['tagId'] });
    }
  });

  it('each is audited as its own tracked action with the actor, the archive with who and when', async () => {
    const tag = await newTag('Audited archive');
    const ops = { archive: randomUUID(), unarchive: randomUUID() };
    await run(w.ada, { command: 'tag.archive', tagId: tag, operationId: ops.archive });
    const archived = (await tagRows()).find((each) => each.id === tag);
    expect(archived?.archived_at).toBeInstanceOf(Date);
    expect(archived?.by).toBe(w.ada.actorId);
    await run(w.ada, { command: 'tag.unarchive', tagId: tag, operationId: ops.unarchive });
    const events = await w.db.admin.execute<{ command: string; actor_id: string; outcome: string }>(
      `select command, actor_id::text as actor_id, outcome from public.audit_events
        where business_id = $1 and operation_id = any($2::text[]) order by seq`,
      [w.alpha, Object.values(ops)],
    );
    // `toEqual`: the driver's rows are not plain objects.
    expect(events).toEqual([
      { command: 'tag.archive', actor_id: w.ada.actorId, outcome: 'applied' },
      { command: 'tag.unarchive', actor_id: w.ada.actorId, outcome: 'applied' },
    ]);
  });

  it('person: tag:write alone, or task keys only, cannot archive or unarchive, and nothing changes', async () => {
    const tag = await newTag('Guarded');
    const before = await tagRows();
    for (const member of [w.noah, w.taskOnly, w.clientA]) {
      for (const command of ['tag.archive', 'tag.unarchive']) {
        // eslint-disable-next-line no-await-in-loop -- each refusal checked on its own
        const answer = await run(member, { command, tagId: tag });
        expect(outcomeOf(answer), command).toStrictEqual({ code: 'SCOPE_NOT_GRANTED', names: [] });
      }
    }
    expect(await tagRows()).toEqual(before);
    expect(await vocabulary()).toContain('Guarded');
  });

  it('client: tag:manage held at one client does not reach the business’s vocabulary', async () => {
    const tag = await newTag('Client held');
    const client = await w.db.app.withBusiness(w.alpha, async (tx) => {
      const id = randomUUID();
      await tx.query(
        `insert into public.clients (business_id, id, name, created_by_actor_id)
         values ($1, $2, $3, $4)`,
        [tx.businessId, id, `Tag Client ${id.slice(0, 6)}`, w.ada.actorId],
      );
      await grantTo(tx, w.noah, 'manage', { kind: 'party', id }, false, 'tag');
      return id;
    });
    expect(client).toBeTruthy();
    const before = await tagRows();
    const answer = await run(w.noah, { command: 'tag.archive', tagId: tag });
    expect(outcomeOf(answer)).toStrictEqual({ code: 'SCOPE_NOT_GRANTED', names: [] });
    expect(await tagRows()).toEqual(before);
  });

  it('business: bravo’s manager cannot archive or unarchive alpha’s tag, and the refusal names nothing of it', async () => {
    const name = `Alpha only ${randomUUID().slice(0, 6)}`;
    const tag = await newTag(name);
    await run(w.ada, { command: 'tag.archive', tagId: await newTag(`${name}b`) });
    const before = await tagRows();
    for (const command of ['tag.archive', 'tag.unarchive']) {
      // eslint-disable-next-line no-await-in-loop -- each refusal checked on its own
      const answer = await w.as(w.bravo, w.bravoOwner, { command, tagId: tag });
      expect(outcomeOf(answer), command).toStrictEqual({ code: 'NOT_FOUND', names: ['tagId'] });
      expect(JSON.stringify(answer)).not.toContain(name);
    }
    expect(await tagRows()).toEqual(before);
  });

  it('race: a tag added while an archive holds the tag waits on its own connection, then is refused', async () => {
    const tag = await newTag('Raced');
    const task = await w.fresh(w.alpha, w.ada, 'raced task');
    const adder = connect(w.db.appUrl);
    try {
      const held = await hold(w.db.appUrl, w.alpha, async (tx) => {
        expect(await archiveTag(tx, { tagId: tag, actorId: w.ada.actorId })).toBe('archived');
      });
      let add: Promise<string> = Promise.resolve('not started');
      try {
        add = adder.withBusiness(
          w.alpha,
          async (tx) => await addTaskTag(tx, { taskId: task, tagId: tag, actorId: w.ada.actorId }),
        );
        await waitingOn(w.db.admin, 'transactionid', 'from public.tags');
      } finally {
        await held.letGo();
      }
      expect(await add).toBe('archived');
      expect(await tagsOn(task)).toStrictEqual([]);
    } finally {
      await adder.close();
    }
  });
});
