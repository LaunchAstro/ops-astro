// SPDX-License-Identifier: AGPL-3.0-only
//
// Production's deploy preflight. Production holds real businesses and real
// sign-ins, which staging's made-up-only preflight refuses by design. So
// production's asks the opposite question: did the made-up seed or its guard
// ever run here? It answers from the seed's own mark, guard schema and watch,
// and reads no business, person or sign-in row. A database holding a real
// sign-in passes it, and fails staging's; one the seed marked fails it. Before
// it connects, the address must be production's project, so a throwaway
// database here is judged directly, and the command refuses its address.
//
// It also asks the installation itself: a build that keeps client data out of
// a made-up installation would stop the team's work on one, so production must
// read real, without the test mark, and an answer it cannot read refuses.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { productionPreflight, stagingSigns } from '../../scripts/ops/deploy.ts';
import {
  madeUpSeedSigns,
  markMadeUp,
  productionSigns,
  type OwnerQuery,
} from '../../scripts/ops/made-up-only.ts';
import { installationSigns, markTestOnly } from '../../scripts/ops/test-mark.ts';
import { createFreshDatabase, type FreshDatabase } from '../support/fresh-database.ts';
import { businessRow, serverUrl } from './staging-no-production-data.fixture.ts';

it("production's preflight reads no business, person or sign-in row", async () => {
  const statements: string[] = [];
  const owner: OwnerQuery = {
    execute<Row>(statement: string): Promise<readonly Row[]> {
      statements.push(statement);
      return Promise.resolve([{ yes: false, mark: null }] as Row[]);
    },
  };
  expect(await madeUpSeedSigns(owner)).toStrictEqual([]);
  expect(statements.length).toBeGreaterThan(0);
  for (const statement of statements) {
    expect(statement).not.toMatch(/\b(?:public|auth|ops)\.[a-z_]+/u);
  }
});

const MADE_UP = 'its installation is still made-up, not real';
const MARKED = 'its installation carries the test mark';
const UNREAD = 'its installation could not be read, so it may be made-up';

let db: FreshDatabase;

/** `work` on the owner's connection in one transaction, always undone. */
async function inRollback(work: (execute: OwnerQuery['execute']) => Promise<void>): Promise<void> {
  const undone = new Error('undone');
  await db.admin
    .transaction(async (execute) => {
      await work(execute);
      throw undone;
    })
    .catch((error: unknown) => {
      if (error !== undone) throw error;
    });
}

describe.skipIf(serverUrl === undefined)("production's deploy preflight, on a database", () => {
  beforeAll(async () => {
    db = await createFreshDatabase({ part: 'prodpre' });
    const url = new URL(serverUrl!);
    url.pathname = `/${db.name}`;
    vi.stubEnv('DATABASE_ADMIN_URL', url.toString());
    await db.admin.execute('create schema if not exists auth');
    await db.admin.execute('create table if not exists auth.users (id uuid, email text)');
    await businessRow(db.admin, 'harbour-real-business');
    await db.admin.execute('insert into auth.users (id, email) values ($1, $2)', [
      randomUUID(),
      'someone@example.com',
    ]);
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await db?.drop();
  });

  it('passes a database holding a real sign-in, which staging’s preflight refuses', async () => {
    expect(await madeUpSeedSigns(db.admin)).toStrictEqual([]);
    expect(await productionSigns(db.admin)).toContain('it carries no made-up mark');
    expect(await stagingSigns()).toContain('it carries no made-up mark');
  });

  it('refuses a database the made-up seed marked and guarded', async () => {
    await markMadeUp(db.admin, []);
    const signs = [
      'it carries the made-up mark',
      'the made-up guard is installed',
      "the made-up guard's watch is installed",
    ];
    expect(await madeUpSeedSigns(db.admin)).toStrictEqual(signs);
  });

  it("refuses this database's address before connecting: it is not production's project", async () => {
    vi.stubEnv('STAGING_PROJECT_REF', 'abcdefghijabcdefghij');
    vi.stubEnv('PRODUCTION_PROJECT_REF', 'zyxwvutsrqzyxwvutsrq');
    expect(await productionPreflight()).toStrictEqual([
      'DATABASE_ADMIN_URL is not a Supabase database host',
    ]);
  });
});

describe.skipIf(serverUrl === undefined)(
  "production's deploy preflight, on an installation",
  () => {
    beforeAll(async () => {
      db = await createFreshDatabase({ part: 'prodinst' });
      await db.admin.execute('create schema if not exists auth');
      await db.admin.execute('create table if not exists auth.users (id uuid, email text)');
    }, 60_000);

    afterAll(async () => {
      await db?.drop();
    });

    it('refuses an installation still made-up, marked for tests or not', async () => {
      await db.admin.execute('update ops.installation set test_only = false');
      expect(await installationSigns(db.admin)).toStrictEqual([MADE_UP]);
      await markTestOnly(db.admin);
      expect(await installationSigns(db.admin)).toStrictEqual([MADE_UP, MARKED]);
    });

    it('marks the installation with the made-up seed, which the first-client gate reads', async () => {
      await db.admin.execute('update ops.installation set test_only = false');
      await markMadeUp(db.admin, []);
      const [row] = await db.admin.execute('select test_only from ops.installation');
      expect(row).toStrictEqual({ test_only: true });
    });

    it('passes one on real data, from before the mark too, and refuses it with the mark on', async () => {
      await inRollback(async (execute) => {
        await execute('alter table ops.installation disable trigger installation_one_way');
        await execute(`update ops.installation set mode = 'real', test_only = true`);
        expect(await installationSigns({ execute })).toStrictEqual([MARKED]);
        await execute('update ops.installation set test_only = false');
        expect(await installationSigns({ execute })).toStrictEqual([]);
        await execute('alter table ops.installation drop column test_only');
        expect(await installationSigns({ execute })).toStrictEqual([]);
      });
    });

    it('refuses an installation it cannot read: no row, or no table', async () => {
      await inRollback(async (execute) => {
        await execute('alter table ops.installation disable trigger installation_one_way');
        await execute('delete from ops.installation');
        expect(await installationSigns({ execute })).toStrictEqual([UNREAD]);
      });
      await inRollback(async (execute) => {
        await execute('alter schema ops rename to ops_elsewhere');
        expect(await installationSigns({ execute })).toStrictEqual([UNREAD]);
      });
    });
  },
);
