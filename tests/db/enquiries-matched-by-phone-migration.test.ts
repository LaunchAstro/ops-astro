// SPDX-License-Identifier: AGPL-3.0-only
//
// The migration that lets an enquiry stand at a client by its phone (#3343), on a database that
// holds enquiries: each stays as it was, `phone` is taken where it was refused, and an unknown
// reason is refused still. Every name is made up.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyMigrations,
  readMigrations,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import { insertActor, insertBusiness, insertPerson } from '../identity/fixture.ts';
import {
  createEmptyDatabase,
  databaseUrlFromEnvironment,
  type EmptyDatabase,
} from '../support/fresh-database.ts';

const ALL = readMigrations('migrations');
const AT = ALL.findIndex((one) => one.version.endsWith('_enquiries_matched_by_phone'));

const live = describe.skipIf(databaseUrlFromEnvironment() === undefined);
let db: EmptyDatabase;
let business: string;
let client: string;

/** One enquiry filed for this reason: `taken`, or the rule that refused it. */
const file = async (reason: string): Promise<string> => {
  try {
    await db.app.withBusiness(business, async (tx) => {
      await tx.query(
        `insert into public.enquiries
           (business_id, client_id, matched_by, form_key, delivery_id, enquiry_id, sent_at,
            name, email, email_normal, how_heard, message, source)
         values ($1, $2, $3, 'made-up', 'd_' || gen_random_uuid(), 'e_1', now(), 'Made Up',
                 'a@example.invalid', 'a@example.invalid', 'Other', 'Hello.', 'direct')`,
        [business, client, reason],
      );
    });
    return 'taken';
  } catch (error) {
    return String((error as Record<string, unknown>)['constraint_name']);
  }
};
const kept = async () => await db.admin.execute('select * from public.enquiries order by id');

live('the matched-by-phone migration on a filled database', () => {
  beforeAll(async () => {
    expect(AT, 'the migration is there').toBeGreaterThan(0);
    db = await createEmptyDatabase({ part: 'enquiryphone' });
    await applyMigrations(db.admin, ALL.slice(0, AT));
    business = await insertBusiness(db.app, 'alpha');
    client = await db.app.withBusiness(business, async (tx) => {
      const actor = await insertActor(tx, await insertPerson(tx, 'Ada'));
      const [row] = await tx.query<{ readonly id: string }>(
        `insert into public.clients (business_id, id, name, created_by_actor_id)
         values ($1, gen_random_uuid(), 'Made Up Co', $2) returning id`,
        [business, actor],
      );
      return String(row?.id);
    });
  }, 300_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('keeps every enquiry, takes a phone, and refuses an unknown reason still', async () => {
    for (const reason of ['new', 'email', 'name']) {
      // oxlint-disable-next-line no-await-in-loop -- one row after another
      expect(await file(reason), reason).toBe('taken');
    }
    expect(await file('phone')).toBe('enquiries_matched_by_check');
    const before = await kept();
    expect(before).toHaveLength(3);
    await db.closeSessions();
    await applyMigrations(db.admin, ALL.slice(0, AT + 1));
    expect(await kept()).toEqual(before);
    expect(await file('phone')).toBe('taken');
    expect(await file('guess')).toBe('enquiries_matched_by_check');
  }, 120_000);
});
