// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: overlapping batches of identifier observations in one business both commit, whatever their order, and lose no person or link
//
// #901: a resolution waits only for the business's first-sighting lock. An
// attach never waits for a link another transaction holds, a survivor's first
// link is inserted under that same lock, and another business's lock is
// another lock. So no two batches can each hold what the other needs.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveIdentifier } from '../../packages/core-records/src/identity/identifier-resolution.ts';
import {
  connect,
  type Database,
  type TenantQuery,
} from '../../packages/core-records/src/tenancy/database.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import {
  insertActor,
  insertBusiness,
  insertIdentifier,
  insertMerge,
  insertPerson,
} from './fixture.ts';
import { runTwoBatches, signal } from './two-batches.ts';

/** Fail a statement that waits on another transaction, rather than wait for it. */
const refuseToWait = (tx: TenantQuery) => tx.query("set local lock_timeout = '2s'");

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn('identifier batches: DATABASE_URL is unset, so nothing was proved.');
}

let db: FreshDatabase;
let second: Database;
let business: string;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  db = await createFreshDatabase({ part: 'batches' });
  business = await insertBusiness(db.app, 'batches');
  second = connect(db.appUrl);
}, 60_000);

afterAll(async () => {
  await second?.close();
  await db?.drop();
});

const world = () => ({ admin: db.admin, apps: [db.app, second], business }) as const;

/** A person with no link of their own, who absorbed the one person `value` names. */
const survivorWithoutLink = (value: string) =>
  db.app.withBusiness(business, async (tx) => {
    const survivor = await insertPerson(tx, 'Survivor');
    const absorbed = await insertPerson(tx, 'Absorbed');
    await insertIdentifier(tx, absorbed, value, 'crm');
    await insertMerge(tx, survivor, absorbed, await insertActor(tx, survivor));
    return survivor;
  });

const linksOf = async (personId: string) => {
  const rows = await db.app.withBusiness(business, (tx) =>
    tx.query<{ value: string }>('select value from person_identifiers where person_id = $1', [
      personId,
    ]),
  );
  return rows.map((row) => row.value);
};

/** Each link carrying `value`, joined to its person so a link without one is missed. */
const linkRows = (value: string) =>
  db.app.withBusiness(business, (tx) =>
    tx.query<{ id: string; person_id: string; source_system: string }>(
      `select l.id, l.person_id, l.source_system
         from person_identifiers l join people p on p.id = l.person_id
        where l.value = $1`,
      [value],
    ),
  );

describe.skipIf(serverUrl === undefined)('batches attaching through merges', () => {
  it('opposite-order attaches through merges to survivors with no link both commit', async () => {
    const values = ['merged-a@example.com', 'merged-b@example.com'] as const;
    const survivors = [await survivorWithoutLink(values[0]), await survivorWithoutLink(values[1])];
    const { endings, people } = await runTwoBatches(world(), [values, values.toReversed()]);
    expect(endings).toEqual(['committed', 'committed']);
    expect(people).toEqual([survivors, survivors.toReversed()]);
    expect(await Promise.all(survivors.map((survivor) => linksOf(survivor)))).toEqual([
      [values[0]],
      [values[1]],
    ]);
  }, 30_000);

  it('batches mixing a first sighting and an attach through a merge, in opposite order, both commit', async () => {
    const values = ['mixed-merge-new@example.com', 'mixed-merge-survivor@example.com'] as const;
    const survivor = await survivorWithoutLink(values[1]);
    const { endings, people } = await runTwoBatches(world(), [values, values.toReversed()]);
    expect(endings).toEqual(['committed', 'committed']);
    expect(people[1]?.toReversed()).toEqual(people[0]);
    expect(people[0]?.[1]).toBe(survivor);
    expect(await linksOf(survivor)).toEqual([values[1]]);
  }, 30_000);
});

describe.skipIf(serverUrl === undefined)('an attach while another holds the link', () => {
  it.each(['commits', 'rolls back'] as const)(
    'an attach does not wait for another attach to the same link, and loses nothing when that one %s',
    async (ending) => {
      const value = `held-link-${ending.replace(' ', '-')}@example.com`;
      const observe = (tx: TenantQuery, sourceSystem: string) =>
        resolveIdentifier(tx, { kind: 'email', value, sourceSystem });
      const first = await db.app.withBusiness(business, (tx) => observe(tx, 'original'));
      if (first.outcome !== 'attached') throw new Error('expected attached');
      const holding = signal();
      const release = signal();
      const holder = db.app
        .withBusiness(business, async (tx) => {
          await observe(tx, 'holder');
          holding.resolve();
          await release.promise;
          if (ending === 'rolls back') throw new Error('rolled back on purpose');
        })
        .catch((error: unknown) => {
          holding.resolve();
          if (!(error instanceof Error && error.message === 'rolled back on purpose')) throw error;
        });
      await holding.promise;
      try {
        const skipped = await second.withBusiness(business, async (tx) => {
          await refuseToWait(tx);
          return await observe(tx, 'skipped');
        });
        expect(skipped).toEqual({ ...first, person: 'existing' });
      } finally {
        release.resolve();
        await holder;
      }
      const link = { id: first.identifierId, person_id: first.personId };
      expect(await linkRows(value)).toEqual([
        { ...link, source_system: ending === 'commits' ? 'holder' : 'original' },
      ]);
      // Only the bookkeeping of the skipped attach is lost: the next one lands.
      await second.withBusiness(business, (tx) => observe(tx, 'next'));
      expect(await linkRows(value)).toEqual([{ ...link, source_system: 'next' }]);
    },
    30_000,
  );
});

describe.skipIf(serverUrl === undefined)('first sightings in two businesses', () => {
  it('a first sighting in one business never waits for one in another', async () => {
    const other = await insertBusiness(db.app, 'first-sighting-other');
    const observation = {
      kind: 'email',
      value: 'two-businesses@example.com',
      sourceSystem: 'import',
    } as const;
    const [here, there] = await db.app.withBusiness(business, async (tx) => {
      const mine = await resolveIdentifier(tx, observation);
      const theirs = await second.withBusiness(other, async (otherTx) => {
        await refuseToWait(otherTx);
        return await resolveIdentifier(otherTx, observation);
      });
      return [mine, theirs];
    });
    expect(here).toMatchObject({ outcome: 'attached', person: 'new' });
    expect(there).toMatchObject({ outcome: 'attached', person: 'new' });
  }, 30_000);
});
