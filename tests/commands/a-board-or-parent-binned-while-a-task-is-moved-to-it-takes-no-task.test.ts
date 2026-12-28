// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: #3808: a board binned while a task is moved onto it, or created on it, and a parent binned while a task is put under it, takes no task: the waiting command is refused and the task and its subtask stay where they were; a live board with no client still takes the task.
//
// #3808: a task moved onto a board, put under a parent or created on a board,
// while another connection bins that board or parent. The move had looked the
// board up and then waited for its row, and took the row's absence for a board
// with no client, so the task landed on a board in the bin. Each of the three
// is refused once the bin has committed, and the task and its subtask stay
// where they were. A board with no client still takes the task.

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { trashSubtree } from '../../packages/core-records/src/tasks/trash.ts';
import { insertBusiness } from '../identity/fixture.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { hold } from '../support/lock-waits.ts';
import { enrol, grantTo, installSpine, type Member } from './fixture.ts';

const serverUrl = databaseUrlFromEnvironment();

let db: FreshDatabase;
let business: string;
let mover: Member;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  db = await createFreshDatabase({ part: 'binned_board' });
  business = await insertBusiness(db.app, 'binned-board');
  await installSpine(db.app, business);
  mover = await enrol(db.app, business, 'mover');
  await db.app.withBusiness(business, async (tx) => {
    await grantTo(tx, mover, 'write');
  });
}, 120_000);

afterAll(async () => {
  await db?.drop();
});

type Body = Readonly<Record<string, unknown>>;

const send = async (body: Body): Promise<CommandResult> =>
  await executeCommand(db.app, business, mover.presented, 'api', {
    operationId: randomUUID(),
    ...body,
  } as never);

const answered = (result: CommandResult): readonly string[] =>
  isCommandRefusal(result) ? [result.code, ...result.names] : ['applied'];

const create = async (title: string, extra: Body = {}): Promise<string> => {
  const made = await send({ command: 'task.create', fields: { title }, ...extra });
  expect(answered(made)).toStrictEqual(['applied']);
  return isCommandRefusal(made) ? '' : (made.recordId ?? '');
};

/** Where a task sits, and its revision. */
const placeOf = async (id: string) => {
  const [row] = await db.admin.execute<{
    board: string | null;
    parent: string | null;
    revision: number;
  }>(
    `select data ->> 'board' as board, data ->> 'parent' as parent, revision::int as revision
       from public.records where id = $1`,
    [id],
  );
  if (row === undefined) throw new Error('the task is gone');
  return { ...row };
};

/**
 * Waits until the command has answered, or until `pg_blocking_pids` names the bin's own backend
 * as what a `for share` read waits on. Which of a command's locked reads meets the bin first is
 * the command's business: a reparent holds its parent before it reads the parent's client.
 */
async function answeredOrBehindBin(bin: number, hasAnswered: () => boolean): Promise<string> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    if (hasAnswered()) return 'answered at once';
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    const [row] = await db.admin.execute<{ behind: boolean }>(
      `select exists (select 1 from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'
          and wait_event = 'transactionid' and strpos(query, 'for share') > 0
          and $1::int = any(pg_blocking_pids(pid))) as behind`,
      [bin],
    );
    if (row?.behind === true) return 'behind the bin';
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    await delay(10);
  }
  throw new Error('the command neither answered nor waited behind the bin');
}

/**
 * `command`, sent while another connection has `binned` in the bin and not yet committed: what
 * it met, then its answer.
 */
async function whileBinning(
  binned: string,
  command: () => Promise<CommandResult>,
): Promise<readonly string[]> {
  let bin = 0;
  const binning = await hold(db.appUrl, business, async (tx) => {
    const [backend] = await tx.query<{ pid: number }>('select pg_backend_pid() as pid', []);
    bin = Number(backend?.pid);
    const trashed = await trashSubtree(tx, { rootId: binned, actorId: mover.actorId });
    expect(trashed).toHaveProperty('batchId');
  });
  let done = false;
  const waiting = command().finally(() => {
    done = true;
  });
  let met = '';
  try {
    met = await answeredOrBehindBin(bin, () => done);
  } finally {
    await binning.letGo();
  }
  return [met, ...answered(await waiting)];
}

describe.skipIf(serverUrl === undefined)('a task sent to a place binned meanwhile', () => {
  it('is not moved onto the board, and its subtask stays with it', async () => {
    const from = await create('The board it is on');
    const to = await create('The board that goes');
    const task = await create('Moved', { board: from });
    const child = await create('Its subtask', { parentId: task });
    const before = [await placeOf(task), await placeOf(child)];
    const answer = await whileBinning(
      to,
      async () =>
        await send({
          command: 'task.move',
          recordId: task,
          expectedRevision: before[0]?.revision,
          board: to,
        }),
    );
    expect(answer).toStrictEqual(['behind the bin', 'NOT_FOUND', 'board']);
    expect([await placeOf(task), await placeOf(child)]).toStrictEqual(before);
  }, 30_000);

  it('is not put under the parent', async () => {
    const parent = await create('The parent that goes');
    const task = await create('Reparented');
    const before = await placeOf(task);
    const answer = await whileBinning(
      parent,
      async () =>
        await send({
          command: 'task.reparent',
          recordId: task,
          expectedRevision: before.revision,
          parentId: parent,
        }),
    );
    expect(answer.slice(0, 3)).toStrictEqual(['behind the bin', 'PARENT_TRASHED', 'parent']);
    expect(await placeOf(task)).toStrictEqual(before);
  }, 30_000);
});

describe.skipIf(serverUrl === undefined)('a new task on a board binned meanwhile', () => {
  it('is not created on the board', async () => {
    const board = await create('The board a new task names');
    const title = `Created ${randomUUID()}`;
    const answer = await whileBinning(
      board,
      async () => await send({ command: 'task.create', fields: { title }, board }),
    );
    expect(answer).toStrictEqual(['behind the bin', 'NOT_FOUND', 'board']);
    const made = await db.admin.execute(
      `select 1 from public.records where business_id = $1 and data ->> 'title' = $2`,
      [business, title],
    );
    expect(made).toHaveLength(0);
  }, 30_000);
});

describe.skipIf(serverUrl === undefined)('a task moved onto a live board with no client', () => {
  it('lands there with its subtask', async () => {
    const board = await create('A board that stays');
    const task = await create('Moved for good');
    const child = await create('Its subtask', { parentId: task });
    const { revision } = await placeOf(task);
    const moved = await send({
      command: 'task.move',
      recordId: task,
      expectedRevision: revision,
      board,
    });
    expect(answered(moved)).toStrictEqual(['applied']);
    expect([(await placeOf(task)).board, (await placeOf(child)).board]).toStrictEqual([
      board,
      board,
    ]);
  });
});
