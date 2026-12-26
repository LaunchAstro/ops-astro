// SPDX-License-Identifier: AGPL-3.0-only
//
// Who may take which step on an uploaded reference (#4004, 20261226030000).
// Every step is tried from every state by every caller the guard tells apart:
// the application and the mail worker on logins of their own, the scan path,
// the reopening path and the database's owner. What the table below does not
// name is refused, so a step added to the guard without a line here fails.
//
// Red on main: the application's role writes `ready` freely, by an insert and
// by an update, and no guard stands.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { outcomeOf, RolledBack } from './file-scan-outcome.ts';
import {
  BYTES,
  DIGEST,
  openScanWorld,
  referenceIn,
  STATES,
  stored,
  type ScanWorld,
  type State,
} from './file-scan-world.ts';

const serverUrl = databaseUrlFromEnvironment();

const CALLERS = ['application', 'mail worker', 'scan path', 'reopening path', 'owner'] as const;
type Caller = (typeof CALLERS)[number];

const BARE = 'refusal = null, scan_engine = null, scanned_at = null';
/** One step each: what is set, or the row deleted. */
const STEPS = {
  'to pending': `status = 'pending', ${BARE}`,
  'to waiting': `status = 'waiting', ${BARE}`,
  'to ready': `status = 'ready', refusal = null, scan_engine = 'by hand', scanned_at = now()`,
  'to refused': `status = 'refused', refusal = 'unreadable', scan_engine = null, scanned_at = null`,
  'to removing': `status = 'removing', ${BARE}`,
  'the upload named': `upload_id = 'another-upload'`,
  'the upload emptied': 'upload_id = null',
  'the size changed': 'declared_bytes = declared_bytes + 1',
  'the digest changed': `declared_digest = 'sha256:' || repeat('b', 64)`,
  'the key changed': `object_key = object_key || 'x'`,
  'a note written': `likes = 'The tone', updated_at = now()`,
  'the time stamped': 'updated_at = now()',
  deleted: undefined,
} as const;
type Step = keyof typeof STEPS;

const ANY = STATES;
type Steps = Partial<Record<Step, readonly State[]>>;
const APPLICATION: Steps = {
  'to pending': ['pending, no upload', 'pending'],
  'to waiting': ['pending, no upload', 'pending', 'waiting'],
  'to refused': ['refused: unreadable'],
  'to removing': ANY,
  'the upload named': ['pending, no upload'],
  'the upload emptied': ['pending, no upload'],
  'a note written': ANY,
  'the time stamped': ANY,
  deleted: ['removing'],
};

/**
 * Everything a caller may do. A step into the state that stands already changes nothing the guard
 * speaks of, so it is open to whoever holds the columns: `refused: unreadable` is what `to refused`
 * writes. The mail worker has the application's rights, and is held as it is.
 */
const MAY: Readonly<Record<Caller, Steps>> = {
  application: APPLICATION,
  'mail worker': APPLICATION,
  'scan path': {
    'to pending': ['pending, no upload', 'pending'],
    'to waiting': ['waiting'],
    'to ready': ['waiting'],
    'to refused': ['waiting', 'refused: unreadable'],
    'to removing': ['removing'],
    'the time stamped': ANY,
  },
  'reopening path': {
    'to pending': ['pending, no upload', 'pending'],
    'to waiting': ['waiting', 'ready', 'refused: missing'],
    'to refused': ['refused: unreadable'],
    'to removing': ['removing'],
  },
  owner: {
    'to pending': ['pending, no upload', 'pending'],
    'to waiting': ['waiting'],
    'to refused': ['refused: unreadable'],
    'to removing': ANY,
    'the upload emptied': ['pending, no upload'],
    'a note written': ANY,
    'the time stamped': ANY,
    deleted: ['removing'],
  },
};

// eslint-disable-next-line max-lines-per-function -- one guard's table, on one database
describe.skipIf(serverUrl === undefined)("the guard on a reference's steps", () => {
  let world: ScanWorld;

  beforeAll(async () => {
    world = await openScanWorld('fsg');
  });
  afterAll(async () => {
    await world?.close();
  });

  /** One statement as a caller, in the business, rolled back whether or not it was taken. */
  const as = async (
    caller: Caller,
    text: string,
    parameters: readonly unknown[],
  ): Promise<string> =>
    await outcomeOf(async () => {
      const inBusiness = async (tx: TenantQuery): Promise<never> => {
        const rows = await tx.query(text, parameters);
        if (rows.length !== 1) throw new Error(`touched ${String(rows.length)} rows`);
        throw new RolledBack();
      };
      if (caller === 'application')
        return await world.db.app.withBusiness(world.alpha.business, inBusiness);
      if (caller === 'mail worker')
        return await world.mail.withBusiness(world.alpha.business, inBusiness);
      return await world.db.admin.transaction(async (execute) => {
        await execute(`select set_config('app.business_id', $1, true)`, [world.alpha.business]);
        if (caller === 'scan path') await execute('set local role ops_astro_scan_path');
        if (caller === 'reopening path') await execute('set local role ops_astro_reopen_path');
        const rows = await execute(text, parameters);
        if (rows.length !== 1) throw new Error(`touched ${String(rows.length)} rows`);
        throw new RolledBack();
      });
    });

  it('knows each caller by the name the database gives it', async () => {
    const [app] = await world.db.app.withBusiness(world.alpha.business, (tx) =>
      tx.query<{ name: string }>('select current_user::text as name'),
    );
    const [mail] = await world.mail.withBusiness(world.alpha.business, (tx) =>
      tx.query<{ name: string }>('select current_user::text as name'),
    );
    const [owner] = await world.db.admin.execute<{ same: boolean }>(
      `select relowner = current_user::regrole as same from pg_class
        where oid = 'public.client_references'::regclass`,
    );
    expect([app?.name, mail?.name, owner?.same]).toEqual([
      world.db.loginRole,
      world.mailLogin,
      true,
    ]);
  });

  it.each(CALLERS)(
    'lets the %s take the steps named for it, and no other, from any state',
    async (caller) => {
      const wrong: string[] = [];
      let taken = 0;
      for (const state of STATES) {
        // oxlint-disable-next-line no-await-in-loop -- one state after another
        const id = await referenceIn(world, state);
        for (const step of Object.keys(STEPS) as Step[]) {
          const set = STEPS[step];
          // oxlint-disable-next-line no-await-in-loop -- one step after another
          const outcome = await as(
            caller,
            set === undefined
              ? 'delete from public.client_references where business_id = $1 and id = $2 returning id'
              : `update public.client_references set ${set} where business_id = $1 and id = $2 returning id`,
            [world.alpha.business, id],
          );
          const may = MAY[caller][step]?.includes(state) === true;
          if (outcome === 'taken') taken += 1;
          const held = may ? outcome === 'taken' : outcome === 'guard' || outcome === 'no right';
          if (!held) wrong.push(`${state}, ${step}: ${outcome}, ${may ? 'may' : 'may not'}`);
          // The owner holds every right on its table, so the guard is all that stops it.
          if (caller === 'owner' && !may && outcome !== 'guard')
            wrong.push(`${state}, ${step}: ${outcome}, not refused by the guard`);
        }
      }
      expect(wrong).toEqual([]);
      expect(taken).toBeGreaterThan(5);
    },
    60_000,
  );

  it.each(CALLERS)('takes an insert from the application alone, as the %s', async (caller) => {
    const { business, client, person, actor } = world.alpha;
    const insert = async (extra: Readonly<Record<string, string>>): Promise<string> => {
      const id = randomUUID();
      const object = randomUUID();
      const columns = Object.keys(extra);
      return await as(
        caller,
        `insert into public.client_references
           (business_id, id, client_id, uploaded_by_person_id, uploaded_by_actor_id, original_name,
            declared_type, declared_bytes, declared_digest, object_id, object_key, part_bytes
            ${columns.map((column) => `, ${column}`).join('')})
         values ($1, $2, $3, $4, $5, 'made-up.pdf', 'application/pdf', $6, $7, $8, $9, 64
            ${columns.map((_, i) => `, $${String(i + 10)}`).join('')}) returning 1`,
        [
          business,
          id,
          client,
          person,
          actor,
          BYTES,
          DIGEST,
          object,
          [business, client, id, object].join('/'),
          ...Object.values(extra),
        ],
      );
    };
    const application = caller === 'application' || caller === 'mail worker';
    const refused = caller === 'owner' || application ? 'guard' : 'no right';
    expect({
      pending: await insert({}),
      upload: await insert({ upload_id: 'an-upload' }),
      waiting: await insert({ status: 'waiting' }),
      ready: await insert({
        status: 'ready',
        scan_engine: 'by hand',
        scanned_at: '2026-01-01T00:00:00Z',
      }),
      refused: await insert({ status: 'refused', refusal: 'virus' }),
      removing: await insert({ status: 'removing' }),
    }).toEqual({
      pending: application ? 'taken' : refused,
      upload: refused,
      waiting: refused,
      ready: refused,
      refused,
      removing: refused,
    });
  });

  it('refuses a second upload on a reference that has one', async () => {
    const id = await referenceIn(world, 'pending, no upload');
    const name = async (upload: string): Promise<string> =>
      await outcomeOf(() =>
        world.db.app.withBusiness(world.alpha.business, (tx) =>
          tx.query(
            'update public.client_references set upload_id = $3 where business_id = $1 and id = $2',
            [tx.businessId, id, upload],
          ),
        ),
      );
    expect(await name('first')).toBe('committed');
    expect(await name('second')).toBe('guard');
    expect((await stored(world, id)).reference?.upload_id).toBe('first');
  });

  it('takes the scan with a removed reference, by the application and by the owner', async () => {
    const byApplication = await referenceIn(world, 'ready');
    const byOwner = await referenceIn(world, 'refused: virus');
    const { business } = world.alpha;
    await world.db.app.withBusiness(business, async (tx) => {
      await tx.query(
        `update public.client_references set status = 'removing', ${BARE}
          where business_id = $1 and id = $2`,
        [business, byApplication],
      );
      await tx.query('delete from public.client_references where business_id = $1 and id = $2', [
        business,
        byApplication,
      ]);
    });
    expect(await stored(world, byApplication)).toEqual({ reference: undefined, scans: [] });
    await world.db.admin.execute(
      `update public.client_references set status = 'removing', ${BARE} where id = $1`,
      [byOwner],
    );
    expect((await stored(world, byOwner)).scans).toHaveLength(1);
    await world.db.admin.execute('delete from public.client_references where id = $1', [byOwner]);
    expect(await stored(world, byOwner)).toEqual({ reference: undefined, scans: [] });
  });

  it('gives neither the application, the mail worker nor the scanner a path role', async () => {
    const { business } = world.alpha;
    const become = async (role: string): Promise<readonly string[]> => {
      const text = `set local role ${role}`;
      return [
        await outcomeOf(() => world.db.app.withBusiness(business, (tx) => tx.query(text))),
        await outcomeOf(() => world.mail.withBusiness(business, (tx) => tx.query(text))),
        await outcomeOf(() => world.scanner.transaction((execute) => execute(text))),
      ];
    };
    const denied = ['no right', 'no right', 'no right'];
    expect(await become('ops_astro_scan_path')).toEqual(denied);
    expect(await become('ops_astro_reopen_path')).toEqual(denied);
  });
});
