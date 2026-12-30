// SPDX-License-Identifier: AGPL-3.0-only
//
// The enquiries migration on a filled database (#3342): every row that was there stays as it
// was, in every table; an enquiry is then taken for a client made before it, once for each
// delivery; and the table keeps what it promises: no other business's client, no change and no
// removal by the application. Every other suite migrates an empty one. Every name is made up.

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
const AT = ALL.findIndex((one) => one.version.endsWith('_enquiries'));

/** One digest a table over every row in `public`, by the table's name. */
async function everyRow(db: EmptyDatabase): Promise<ReadonlyMap<string, string>> {
  const tables = await db.admin.execute<{ readonly name: string }>(
    `select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' order by 1`,
  );
  const digests = new Map<string, string>();
  for (const { name } of tables) {
    // oxlint-disable-next-line no-await-in-loop -- one table after another, on one connection
    const [row] = await db.admin.execute<{ readonly digest: string }>(
      `select count(*) || ':' || md5(coalesce(string_agg(t::text, '|' order by t::text), ''))
                as digest from public."${name}" t`,
    );
    digests.set(name, String(row?.digest));
  }
  return digests;
}

const ENQUIRY = `insert into public.enquiries
     (business_id, client_id, matched_by, form_key, delivery_id, enquiry_id, sent_at, name, email,
      email_normal, how_heard, message, source)
   values ($1, $2, 'email', 'made-up', $3, 'e_1', now(), 'Made Up', 'a@example.invalid',
           'a@example.invalid', 'Other', 'Hello.', 'direct')`;

const live = describe.skipIf(databaseUrlFromEnvironment() === undefined);
let db: EmptyDatabase;
/** A business and a client it had before the migration. */
let alpha: readonly [business: string, client: string];
let bravo: readonly [business: string, client: string];

const filled = async (key: string): Promise<readonly [string, string]> => {
  const business = await insertBusiness(db.app, key);
  const client = await db.app.withBusiness(business, async (tx) => {
    const actor = await insertActor(tx, await insertPerson(tx, `Person of ${key}`));
    const [row] = await tx.query<{ readonly id: string }>(
      `insert into public.clients (business_id, id, name, created_by_actor_id)
       values ($1, gen_random_uuid(), $2, $3) returning id`,
      [business, `Client of ${key}`, actor],
    );
    return String(row?.id);
  });
  return [business, client];
};

/** `taken`, or the constraint or words the statement was refused with. */
const tried = async (
  business: string,
  statement: string,
  parameters: readonly unknown[],
): Promise<string> => {
  try {
    await db.app.withBusiness(business, async (tx) => await tx.query(statement, parameters));
    return 'taken';
  } catch (error) {
    const { constraint_name: constraint, message } = error as Record<string, unknown>;
    return String(constraint ?? message);
  }
};

live('the enquiries migration on a filled database', () => {
  beforeAll(async () => {
    expect(AT, 'the migration is there').toBeGreaterThan(0);
    db = await createEmptyDatabase({ part: 'enquiries' });
    await applyMigrations(db.admin, ALL.slice(0, AT));
    alpha = await filled('alpha');
    bravo = await filled('bravo');
  }, 300_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('changes no row, then takes an enquiry for a client made before it, and keeps its rules', async () => {
    const before = await everyRow(db);
    expect(before.get('clients')).toMatch(/^2:/u);
    expect(before.has('enquiries')).toBe(false);
    await db.closeSessions();
    await applyMigrations(db.admin, ALL.slice(0, AT + 1));
    const { enquiries, ...others } = Object.fromEntries(await everyRow(db));
    expect(others).toEqual(Object.fromEntries(before));
    expect(enquiries).toMatch(/^0:/u);

    const [business, client] = alpha;
    expect(await tried(business, ENQUIRY, [business, client, 'd_1'])).toBe('taken');
    expect(await tried(business, ENQUIRY, [business, client, 'd_1'])).toBe(
      'enquiries_one_delivery',
    );
    // Another business may hold the same delivery id, and never this one's client.
    expect(await tried(bravo[0], ENQUIRY, [bravo[0], bravo[1], 'd_1'])).toBe('taken');
    expect(await tried(bravo[0], ENQUIRY, [bravo[0], client, 'd_2'])).toMatch(/fkey/u);
    expect(await tried(bravo[0], ENQUIRY, [business, client, 'd_3'])).toMatch(
      /row-level security/u,
    );
    for (const statement of [
      "update public.enquiries set message = 'Changed.' where business_id = $1",
      'delete from public.enquiries where business_id = $1',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each statement on its own line
      expect(await tried(business, statement, [business]), statement).toMatch(/permission denied/u);
    }
    const kept = await db.admin.execute(
      'select business_id, client_id, message from public.enquiries order by business_id',
    );
    expect(kept).toHaveLength(2);
    expect(kept).toContainEqual({ business_id: business, client_id: client, message: 'Hello.' });
  }, 120_000);
});
