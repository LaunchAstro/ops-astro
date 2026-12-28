// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Subtask list reach (#3809): staff on the parent's client see its subtasks, each judged on its own client; another client's staff, a former member, the client's own people and a reader of the parent alone gain none.
//
// A task's subtasks and a single task answer to one rule (#3809): staff whose
// task access comes through one client see that client's subtasks, each judged
// on its own client, and nobody else gains one. The world plants another
// client's task under the parent (`steps-world.ts`).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readTaskFamily } from '../../packages/core-records/src/index.ts';
import { enrol, grantTo, shareWithClient, type Member } from '../commands/fixture.ts';
import {
  alpha,
  CANARY,
  CLIENT_A,
  CLIENT_B,
  command,
  dropSteps,
  ids,
  owner,
  revisionOf,
  seed,
  seeded,
  serverUrl,
  stepsOf,
  titles,
} from './steps-world.ts';

const parent = (): string => ids['parent'] ?? '';
const onClient = async (member: Member, client: string): Promise<void> => {
  await seeded().app.withBusiness(alpha, async (tx) => {
    await grantTo(tx, member, 'read', { kind: 'party', id: client });
  });
};

/** The subtasks the family read hands this person, as they hold their grants now. */
const childrenFor = async (member: Member): Promise<readonly string[]> =>
  await seeded().app.withBusiness(alpha, async (tx) => {
    const [type] = await tx.query<{ readonly id: string }>(
      `select id from public.record_types where business_id = $1 and key = 'task'`,
      [alpha],
    );
    const family = await readTaskFamily(tx, type?.id ?? '', parent(), [
      { kind: 'person', id: member.personId },
      { kind: 'actor', id: member.actorId },
    ]);
    return family.children.map((child) => child.id);
  });

beforeAll(async () => {
  await seed();
}, 180_000);
afterAll(dropSteps);

describe.skipIf(serverUrl === undefined)('a task’s subtasks, for a reader through a client', () => {
  it('are listed to staff on that client, but not one filed under another client', async () => {
    const staff = await enrol(seeded().app, alpha, 'one-client');
    await onClient(staff, CLIENT_A);
    const { steps, body } = await stepsOf(alpha, staff, parent());
    expect(titles(steps)).toStrictEqual(['Write the copy', 'Check the forms']);
    expect(body).not.toContain(CANARY);
    expect(body).not.toContain(ids['stray']);
  });

  it('are not listed to staff on another client, nor for a grant on the parent alone', async () => {
    const elsewhere = await enrol(seeded().app, alpha, 'other-client');
    await onClient(elsewhere, CLIENT_B);
    // Only the task that is that client's own, whoever's parent it stands under.
    expect(await childrenFor(elsewhere)).toStrictEqual([ids['stray']]);
    const alone = await enrol(seeded().app, alpha, 'parent-alone');
    await seeded().app.withBusiness(alpha, async (tx) => {
      await grantTo(tx, alone, 'read', { kind: 'record', id: parent() });
    });
    expect((await stepsOf(alpha, alone, parent())).steps).toStrictEqual([]);
  });

  it('are not listed to someone who has left, on the same grant', async () => {
    const former = await enrol(seeded().app, alpha, 'former');
    await onClient(former, CLIENT_A);
    expect(await childrenFor(former)).toHaveLength(2);
    await seeded().admin.execute(
      'update public.memberships set active = false, ended_at = clock_timestamp() where person_id = $1',
      [former.personId],
    );
    expect(await childrenFor(former)).toStrictEqual([]);
  });
});

describe.skipIf(serverUrl === undefined)('a task’s subtasks, once shared or binned', () => {
  it('are listed to the client’s own people only where shared with them', async () => {
    const outsider = await shareWithClient(seeded().app, alpha, owner, parent());
    await onClient(outsider, CLIENT_A);
    expect(await childrenFor(outsider)).toStrictEqual([]);
    await seeded().app.withBusiness(alpha, async (tx) => {
      await grantTo(tx, outsider, 'read', { kind: 'record', id: ids['first'] ?? '' });
    });
    expect(await childrenFor(outsider)).toStrictEqual([ids['first']]);
  });

  it('leave the list once in the bin', async () => {
    const staff = await enrol(seeded().app, alpha, 'bin-reader');
    await onClient(staff, CLIENT_A);
    const second = ids['second'] ?? '';
    await command(alpha, owner, {
      command: 'task.trash',
      recordId: second,
      expectedRevision: await revisionOf(second),
    });
    expect(await childrenFor(staff)).toStrictEqual([ids['first']]);
  });
});
