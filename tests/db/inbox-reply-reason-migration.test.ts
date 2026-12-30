// SPDX-License-Identifier: AGPL-3.0-only
//
// #4056's migration on a filled database: every entry already there stays as it
// was, `reply` is taken where it was refused, an unknown reason is still
// refused, and no other check on the table moves. Every other suite migrates an
// empty one.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INBOX_REASONS } from '../../packages/core-records/src/index.ts';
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

const NAME = 'inbox_reply_reason';
const ALL = readMigrations('migrations');
const AT = ALL.findIndex((one) => one.version.includes(NAME));

/** Every entry as stored, and every check on the table but the one that changes. */
const stored = async (
  db: EmptyDatabase,
): Promise<readonly [readonly unknown[], readonly unknown[]]> => [
  await db.admin.execute('select * from public.inbox_items order by id', []),
  await db.admin.execute(
    `select conname, pg_get_constraintdef(oid) as rule from pg_constraint
      where conrelid = 'public.inbox_items'::regclass and conname <> 'inbox_items_reason_known'
      order by conname`,
    [],
  ),
];

/** One entry of this reason: taken, or the name of the check that refused it. */
const raise = async (
  db: EmptyDatabase,
  at: { readonly alpha: string; readonly person: string; readonly task: string },
  reason: string,
): Promise<string> => {
  try {
    await db.app.withBusiness(at.alpha, async (tx) => {
      await tx.query(
        `insert into public.inbox_items (business_id, id, recipient_person_id,
           subject_record_id, reason, fact_kind, fact_id, owed)
         values ($1, gen_random_uuid(), $2, $3, $4, 'record', $5, $4 <> 'run_finished')`,
        [at.alpha, at.person, at.task, reason, randomUUID()],
      );
    });
    return 'taken';
  } catch (error) {
    return String((error as Record<string, unknown>)['constraint_name']);
  }
};

describe.skipIf(databaseUrlFromEnvironment() === undefined)('The reply reason migration', () => {
  let db: EmptyDatabase;
  let alpha: string;
  let person: string;
  let task: string;

  beforeAll(async () => {
    expect(AT).toBeGreaterThan(0);
    db = await createEmptyDatabase({ part: 'replyreason' });
    await applyMigrations(db.admin, ALL.slice(0, AT));
    alpha = await insertBusiness(db.app, 'alpha');
    await db.app.withBusiness(alpha, async (tx) => {
      person = await insertPerson(tx, 'Ada');
      task = await createTask(tx, await installTaskSpine(tx), {
        title: 'A task',
        parentId: null,
      });
    });
  }, 300_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('keeps every entry, takes a reply, and changes no other check', async () => {
    for (const reason of INBOX_REASONS) {
      // oxlint-disable-next-line no-await-in-loop -- one entry at a time
      expect(await raise(db, { alpha, person, task }, reason), reason).toBe(
        reason === 'reply' ? 'inbox_items_reason_known' : 'taken',
      );
    }
    const before = await stored(db);
    expect(before[0]).toHaveLength(INBOX_REASONS.length - 1);
    await db.closeSessions();
    await applyMigrations(db.admin, ALL.slice(0, AT + 1));
    expect(await stored(db)).toEqual(before);
    expect(await raise(db, { alpha, person, task }, 'reply')).toBe('taken');
    expect(await raise(db, { alpha, person, task }, 'poke')).toBe('inbox_items_reason_known');
  }, 120_000);
});
