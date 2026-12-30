// SPDX-License-Identifier: AGPL-3.0-only
//
// #4058's migration on a filled database: a business already there takes the
// moment it arrives as the start of its unread, so none of its old messages
// lights up, and nobody has a marker yet. Every other suite migrates an empty one.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installTaskSpine } from '../../packages/core-records/src/tasks/install.ts';
import {
  applyMigrations,
  readMigrations,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import { insertBusiness, insertPerson } from '../identity/fixture.ts';
import {
  createEmptyDatabase,
  databaseUrlFromEnvironment,
  type EmptyDatabase,
} from '../support/fresh-database.ts';
import { createTask } from '../tasks/fixture.ts';

const ALL = readMigrations('migrations');
const ADD_MARK = `insert into public.task_read_marks
    (business_id, task_id, person_id, internal_read_at) values ($1, $2, $3, $4)`;
const AT = ALL.findIndex((one) => one.version.includes('task_read_marks'));

describe.skipIf(databaseUrlFromEnvironment() === undefined)('The task read marks migration', () => {
  let db: EmptyDatabase;
  let alpha: string;
  let person: string;
  let task: string;

  beforeAll(async () => {
    expect(AT).toBeGreaterThan(0);
    db = await createEmptyDatabase({ part: 'taskreadmarks' });
    await applyMigrations(db.admin, ALL.slice(0, AT));
    alpha = await insertBusiness(db.app, 'alpha');
    await db.app.withBusiness(alpha, async (tx) => {
      person = await insertPerson(tx, 'Ada');
      task = await createTask(tx, await installTaskSpine(tx), { title: 'A task', parentId: null });
    });
  }, 300_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('starts an old business at its own moment, with no marker, and takes only one that says something', async () => {
    const before = await db.admin.execute<{ readonly now: Date }>(
      'select clock_timestamp() as now',
      [],
    );
    await db.closeSessions();
    await applyMigrations(db.admin, ALL.slice(0, AT + 1));
    const since = await db.admin.execute<{ readonly late: boolean }>(
      'select task_unread_since >= $2::timestamptz as late from public.businesses where id = $1',
      [alpha, before[0]?.now.toISOString()],
    );
    expect(since).toEqual([{ late: true }]);
    expect(await db.admin.execute('select 1 from public.task_read_marks', [])).toEqual([]);
    const add = async (at: string | null): Promise<string> => {
      try {
        await db.app.withBusiness(alpha, async (tx) => {
          await tx.query(ADD_MARK, [alpha, task, person, at]);
        });
        return 'taken';
      } catch (error) {
        return String((error as Record<string, unknown>)['constraint_name']);
      }
    };
    expect(await add(null)).toBe('task_read_marks_says_something');
    expect(await add(new Date().toISOString())).toBe('taken');
  }, 120_000);
});
