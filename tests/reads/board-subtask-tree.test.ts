// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: The Tasks list nests subtasks (#3292): task.board names each served subtask's parent, serves a parent as context when a filter matches only its subtask, never serves or names a parent the reader cannot read, and leaves the to-do scope unchanged
//
// The Tasks list nests a subtask under its parent instead of drawing it as a
// row of its own, so the board read says which row each subtask sits under.
// A filter that matches only a subtask still serves its parent, marked as
// context, so the subtask is never unfindable; a subtask's parent the reader
// cannot read is never served; and the to-do scope reads as it did.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertBusiness } from '../identity/fixture.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { enrol, grantTo, installSpine, type Member } from '../commands/fixture.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import type { BusinessId } from '../../packages/core-records/src/index.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn(
    'board-subtask-tree: DATABASE_URL is unset, so nothing below ran and nothing is proved.',
  );
}

type Body = Readonly<Record<string, unknown>>;
interface Row {
  readonly id: string;
  readonly title: string | null;
  readonly parent?: string;
  readonly context?: true;
}

let db: FreshDatabase;
let alpha: BusinessId;
let owner: Member;
let helper: Member;
let outsider: Member;

const command = async (body: Body) => {
  const answer = await executeCommand(db.app, alpha, owner.presented, 'api', {
    operationId: randomUUID(),
    ...body,
  } as never);
  if (isCommandRefusal(answer))
    throw new Error(`${String(body['command'])} refused ${answer.code}`);
  return answer;
};

const revisionOf = async (recordId: string): Promise<number> => {
  const rows = await db.admin.execute<{ readonly revision: string }>(
    `select revision::text as revision from public.records where id = $1`,
    [recordId],
  );
  return Number(rows[0]?.revision);
};

const made = async (title: string, parentId?: string): Promise<string> =>
  (await command({ command: 'task.create', fields: { title }, parentId })).recordId ?? '';

const board = async (who: Member, operands: Body = {}): Promise<readonly Row[]> => {
  const read = await executeRead(db.app, alpha, who.presented, {
    read: 'task.board',
    board: null,
    ...operands,
  } as never);
  if (isCommandRefusal(read) || !('tasks' in read))
    throw new Error(`task.board refused ${JSON.stringify(read).slice(0, 200)}`);
  return read.tasks as unknown as readonly Row[];
};

const byTitle = (rows: readonly Row[], title: string): Row | undefined =>
  rows.find((row) => row.title === title);

let parent: string;
let first: string;
let second: string;
let grandchild: string;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  db = await createFreshDatabase({ part: 'b8t' });
  alpha = (await insertBusiness(db.app, 'subtask-tree')) as BusinessId;
  await installSpine(db.app, alpha);
  owner = await enrol(db.app, alpha, 'owner');
  helper = await enrol(db.app, alpha, 'helper');
  outsider = await enrol(db.app, alpha, 'outsider');
  await db.app.withBusiness(alpha, async (tx) => {
    for (const action of ['read', 'write', 'assign'] as const) {
      // eslint-disable-next-line no-await-in-loop -- one transaction, one statement at a time
      await grantTo(tx, owner, action);
    }
    // An assignee filter reads people: the owner may name whom it narrows to.
    await grantTo(tx, owner, 'read', undefined, false, 'person');
  });
  parent = await made('Google Ads');
  first = await made('Keyword list', parent);
  second = await made('Ad copy', parent);
  grandchild = await made('Headlines', second);
  await made('Unrelated');
  await command({
    command: 'task.assign',
    recordId: first,
    expectedRevision: await revisionOf(first),
    fields: { assignee: helper.personId },
  });
  // The outsider reads one subtask only, not the parent above it.
  await db.app.withBusiness(alpha, async (tx) => {
    await grantTo(tx, outsider, 'read', { kind: 'record', id: first });
  });
}, 180_000);

afterAll(async () => {
  await db?.drop();
});

describe.skipIf(serverUrl === undefined)(
  'the board read serves subtasks under their parent',
  () => {
    it('names the parent of every subtask and of none of the top-level tasks', async () => {
      const rows = await board(owner);
      expect(rows.map((row) => row.title).toSorted()).toStrictEqual(
        ['Ad copy', 'Google Ads', 'Headlines', 'Keyword list', 'Unrelated'].toSorted(),
      );
      expect(byTitle(rows, 'Google Ads')?.parent).toBeUndefined();
      expect(byTitle(rows, 'Unrelated')?.parent).toBeUndefined();
      expect(byTitle(rows, 'Keyword list')?.parent).toBe(parent);
      expect(byTitle(rows, 'Ad copy')?.parent).toBe(parent);
      expect(byTitle(rows, 'Headlines')?.parent).toBe(second);
      expect(rows.filter((row) => row.context === true)).toStrictEqual([]);
    });

    it('serves the parent as context when an assignee filter matches only its subtask', async () => {
      const rows = await board(owner, { person: helper.personId });
      expect(rows.map((row) => row.id).toSorted()).toStrictEqual([parent, first].toSorted());
      expect(byTitle(rows, 'Google Ads')?.context).toBe(true);
      expect(byTitle(rows, 'Keyword list')?.context).toBeUndefined();
      expect(byTitle(rows, 'Keyword list')?.parent).toBe(parent);
    });

    it('serves the subtasks under a matched parent, whatever the filter says of them', async () => {
      await command({
        command: 'task.assign',
        recordId: parent,
        expectedRevision: await revisionOf(parent),
        fields: { assignee: owner.personId },
      });
      const rows = await board(owner, { person: owner.personId });
      expect(rows.map((row) => row.id).toSorted()).toStrictEqual(
        [parent, first, second, grandchild].toSorted(),
      );
      expect(rows.filter((row) => row.context === true)).toStrictEqual([]);
    });
  },
);

describe.skipIf(serverUrl === undefined)(
  'the board read keeps its reach and its to-do scope',
  () => {
    it('never serves a parent the reader cannot read', async () => {
      const rows = await board(outsider);
      expect(rows.map((row) => row.id)).toStrictEqual([first]);
      expect(rows[0]?.parent).toBeUndefined();
    });

    it('leaves the to-do scope as it was: no tree, no parent named', async () => {
      const read = await executeRead(db.app, alpha, owner.presented, {
        read: 'task.board',
        mode: 'aggregate',
        person: owner.personId,
      } as never);
      if (isCommandRefusal(read) || !('tasks' in read))
        throw new Error(`task.board refused ${JSON.stringify(read).slice(0, 200)}`);
      const rows = read.tasks as unknown as readonly Row[];
      expect(rows.map((row) => row.id)).toStrictEqual([parent]);
      expect(rows[0]?.parent).toBeUndefined();
    });
  },
);
