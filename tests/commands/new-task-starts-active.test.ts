// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A new task starts Active from New task by an owner or a teammate, in the app, the API or the CLI, with its start date, and is not under the Review move; Needs review named on create or set later is kept; another business is untouched
//
// #2582 (owner, register 28): a new task starts Active, and Needs review is
// only ever set on purpose. A task made from New task, by an owner or by a
// teammate, through the web app, the API or the CLI, lands in the first
// started state with its start date stamped; it is not in Needs review and it
// is not counted under the Review move. Naming Needs review on create, or
// setting it later, still works. Another business is untouched.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertBusiness } from '../identity/fixture.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { enrol, grantTo, installSpine, type Member } from './fixture.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import type { TaskBoardResult } from '../../packages/core-wire/src/index.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn('new-task-starts-active: DATABASE_URL is unset, so nothing below ran.');
}

type Command = Parameters<typeof executeCommand>[4];
type Entry = Parameters<typeof executeCommand>[3];

let db: FreshDatabase;
let alpha: string;
let bravo: string;
let owner: Member;
let teammate: Member;
let other: Member;

const run = async (business: string, who: Member, entry: Entry, command: Command) =>
  await executeCommand(db.app, business, who.presented, entry, command);

const create = async (
  business: string,
  who: Member,
  entry: Entry,
  extra: Readonly<Record<string, unknown>> = {},
): Promise<{ readonly id: string; readonly revision: number }> => {
  const made = await run(business, who, entry, {
    command: 'task.create',
    operationId: randomUUID(),
    fields: { title: `new task ${randomUUID().slice(0, 6)}` },
    ...extra,
  } as Command);
  if (isCommandRefusal(made)) throw new Error(`create refused ${made.code}`);
  return { id: made.recordId ?? '', revision: made.revision ?? 0 };
};

/** The stored state's key and category, and whether a start date was stamped. */
const stateOf = async (id: string) =>
  (
    await db.admin.execute<{
      readonly key: string | null;
      readonly category: string | null;
      readonly started: boolean;
    }>(
      `select s.txt_1 as key, s.txt_2 as category, r.data ? 'started_at' as started
         from public.records r
         left join public.records s on s.business_id = r.business_id and s.id = r.uuid_1
        where r.id = $1`,
      [id],
    )
  )[0];

/** How the board draws the task: its state's key and whose move (the Review filter). */
const onBoard = async (business: string, who: Member, id: string) => {
  const answer = await executeRead(db.app, business, who.presented, {
    read: 'task.board',
    board: null,
  });
  if (isCommandRefusal(answer)) throw new Error(`task.board refused ${answer.code}`);
  const row = (answer as TaskBoardResult).tasks.find((task) => task.id === id);
  return { state: row?.state?.key, move: row?.todo?.whoseMove };
};

async function setUp(): Promise<void> {
  db = await createFreshDatabase({ part: 'f' });
  alpha = await insertBusiness(db.app, 'new-task-active-a');
  bravo = await insertBusiness(db.app, 'new-task-active-b');
  await installSpine(db.app, alpha);
  await installSpine(db.app, bravo);
  owner = await enrol(db.app, alpha, 'owner');
  teammate = await enrol(db.app, alpha, 'teammate');
  other = await enrol(db.app, bravo, 'other');
  await db.app.withBusiness(alpha, async (tx) => {
    await grantTo(tx, owner, 'read');
    await grantTo(tx, owner, 'write');
    await grantTo(tx, owner, 'assign');
    await grantTo(tx, owner, 'share');
    await grantTo(tx, owner, 'manage');
    await grantTo(tx, teammate, 'write');
  });
  await db.app.withBusiness(bravo, async (tx) => {
    await grantTo(tx, other, 'write');
  });
}

beforeAll(async () => {
  if (serverUrl !== undefined) await setUp();
}, 60_000);

afterAll(async () => {
  await db?.drop();
});

describe.skipIf(serverUrl === undefined)('a new task starts Active', () => {
  it.each([
    ['an owner in the web app', 'owner', 'app'],
    ['an owner through the API', 'owner', 'api'],
    ['a teammate in the web app', 'teammate', 'app'],
    ['a teammate through the CLI', 'teammate', 'cli'],
  ] as const)('%s: the task starts Active, with its start date', async (_who, role, entry) => {
    const made = await create(alpha, role === 'owner' ? owner : teammate, entry);
    expect(await stateOf(made.id)).toStrictEqual({
      key: 'active',
      category: 'started',
      started: true,
    });
    expect(await onBoard(alpha, owner, made.id)).toStrictEqual({ state: 'active', move: 'Team' });
  });

  it('a subtask starts Active too', async () => {
    const parent = await create(alpha, owner, 'app');
    const child = await create(alpha, teammate, 'app', { parentId: parent.id });
    expect((await stateOf(child.id))?.key).toBe('active');
  });

  it('another business is untouched, and its own new task starts Active', async () => {
    const before = await db.admin.execute<{ readonly n: string }>(
      `select count(*)::text as n from public.records where business_id = $1`,
      [bravo],
    );
    await create(alpha, owner, 'app');
    const after = await db.admin.execute<{ readonly n: string }>(
      `select count(*)::text as n from public.records where business_id = $1`,
      [bravo],
    );
    expect(after[0]?.n).toBe(before[0]?.n);
    const theirs = await create(bravo, other, 'app');
    expect((await stateOf(theirs.id))?.key).toBe('active');
  });
});

describe.skipIf(serverUrl === undefined)('Needs review only on purpose', () => {
  it('Needs review named on create is kept: set on purpose', async () => {
    const made = await create(alpha, owner, 'app', { stateKey: 'needs_review' });
    expect(await stateOf(made.id)).toStrictEqual({
      key: 'needs_review',
      category: 'unstarted',
      started: false,
    });
  });

  it('Needs review set later still works', async () => {
    const made = await create(alpha, teammate, 'app');
    const [review] = await db.admin.execute<{ readonly id: string }>(
      `select id::text as id from public.records
        where business_id = $1 and txt_1 = 'needs_review' and txt_2 = 'unstarted'`,
      [alpha],
    );
    const set = await run(alpha, teammate, 'app', {
      command: 'task.set_state',
      operationId: randomUUID(),
      recordId: made.id,
      expectedRevision: made.revision,
      stateId: review?.id,
    } as Command);
    expect(isCommandRefusal(set)).toBe(false);
    expect((await stateOf(made.id))?.key).toBe('needs_review');
  });
});
