// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: the hosted endings worker finds every business's recorded jobs on two narrow logins of its own, and does not start on a login that can do more
//
// The hosted endings worker on logins of its own and none of the owner's: it
// finds every recorded job of every business as the lookup and application
// logins `scripts/ops/endings-logins.ts` makes, says how many businesses it
// asked, and will not start on a login that can do more, whatever setting
// names it. The Edge Function is a stand-in that notes each call.
//
// The logins have fixed names and belong to the whole server, so this file has
// a Postgres of its own.

import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { retryHostedJobs } from '../../apps/endings/hosted-pass.ts';
import { main as endingsLoop } from '../../apps/endings/loop.ts';
import { connectAsAdmin, type Database } from '../../packages/core-records/src/index.ts';
import {
  endLogins,
  ENDINGS_LOGINS,
  loginsToMake,
  makeLogins,
} from '../../scripts/ops/endings-logins.ts';
import type { LoginAddress } from '../../scripts/ops/staging-logins.ts';
import { insertActor, insertBusiness, insertLogin, insertPerson } from '../identity/fixture.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { usePrivateTraceCluster } from '../support/private-trace-cluster.ts';

const noDatabase = databaseUrlFromEnvironment() === undefined;
usePrivateTraceCluster();

interface Asked {
  readonly job: string;
  readonly business: string;
  readonly id: string;
}

let db: FreshDatabase;
let addresses: readonly LoginAddress[] = [];
const businesses: string[] = [];

/** This server's address for the login that serves `setting`. */
function urlFor(setting: string): string {
  const made = addresses.find((each) => each.login.setting === setting);
  const url = new URL(db.appUrl);
  url.username = made?.login.role ?? '';
  url.password = made?.password ?? '';
  return url.toString();
}
const ownerUrl = (): string => {
  const url = new URL(databaseUrlFromEnvironment() ?? '');
  url.pathname = `/${db.name}`;
  return url.toString();
};
const settings = (changed: Readonly<Record<string, string>> = {}): Record<string, string> => ({
  DATABASE_URL: urlFor('DATABASE_URL'),
  DATABASE_LOOKUP_URL: urlFor('DATABASE_LOOKUP_URL'),
  GOTRUE_URL: 'https://project.example.test/auth/v1',
  AUTH_ADMIN_SECRET: randomBytes(32).toString('base64url'),
  ...changed,
});

/** One person of `business` with one job of each kind owed. */
async function owesOneOfEach(business: string): Promise<void> {
  await db.app.withBusiness(business as never, async (tx) => {
    const person = await insertPerson(tx, 'Made-up person');
    const actor = await insertActor(tx, person);
    const login = await insertLogin(tx, randomUUID());
    await tx.query(
      'insert into public.access_endings (business_id, person_id, login_id, ended_by_actor_id) values ($1, $2, $3, $4)',
      [business, person, login, actor],
    );
    await tx.query(
      `insert into public.factor_resets (business_id, person_id, login_id, reset_by_actor_id, provider_factor_id)
       values ($1, $2, $3, $4, 'made-up-factor')`,
      [business, person, login, actor],
    );
    const invitation = randomUUID();
    await tx.query(
      `insert into public.invitations (business_id, id, person_id, role_key, address, state,
         expires_at, ended_at, created_by_actor_id)
       values ($1, $2, $3, 'member', $4, 'accepted', now() + interval '7 days', now(), $5)`,
      [business, invitation, person, `${randomUUID()}@example.test`, actor],
    );
    await tx.query(
      'insert into public.login_provisions (business_id, id, invitation_id, login_id) values ($1, $2, $3, $4)',
      [business, randomUUID(), invitation, login],
    );
  });
}

/** The loop run in this process against a stand-in function, with what it said and asked. */
async function run(
  env: Readonly<Record<string, string>>,
): Promise<{ code: number; out: string; err: string; asked: readonly Asked[] }> {
  const asked: Asked[] = [];
  vi.stubGlobal('fetch', (_url: unknown, init: RequestInit) => {
    const job = JSON.parse(String(init.body)) as Asked;
    asked.push(job);
    const value = job.job === 'provision' ? 'made' : 'done';
    return Promise.resolve(Response.json({ ok: true, value }));
  });
  const heard = { out: '', err: '' };
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
    heard.out += String(text);
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((text) => {
    heard.err += String(text);
    return true;
  });
  const code = await endingsLoop(['--once'], env);
  return { code, ...heard, asked };
}

// oxlint-disable-next-line max-lines-per-function -- one server's logins, and the cases that share them
describe.skipIf(noDatabase)('the hosted endings worker on its own narrow logins', () => {
  beforeAll(async () => {
    db = await createFreshDatabase({ part: 'endings_narrow' });
    const logins = await loginsToMake(db.admin.execute);
    addresses = logins.map((login) => ({
      login,
      password: randomBytes(24).toString('base64url'),
      address: '',
    }));
    await db.admin.transaction(async (execute) => {
      await makeLogins(execute, addresses);
    });
    for (const { login } of addresses) {
      // oxlint-disable-next-line no-await-in-loop -- one login after another
      await db.admin.execute(`grant connect on database "${db.name}" to ${login.role}`);
    }
    for (const key of ['narrow-one', 'narrow-two']) {
      // oxlint-disable-next-line no-await-in-loop -- one business after another
      const business = await insertBusiness(db.app, key);
      businesses.push(business);
      // oxlint-disable-next-line no-await-in-loop -- one business after another
      await owesOneOfEach(business);
    }
    businesses.sort();
  }, 180_000);
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  afterAll(async () => {
    // The connect grants above are the test's own; without them `endLogins` finds one group each.
    for (const { login } of addresses) {
      // oxlint-disable-next-line no-await-in-loop -- one login after another
      await db.admin.execute(`revoke connect on database "${db.name}" from ${login.role}`);
    }
    if (db !== undefined) await db.admin.transaction(async (execute) => await endLogins(execute));
    await db?.drop();
  });

  it('it finds each kind of job in every business, bans before provisions across them, and says how many it asked', async () => {
    const { code, out, asked } = await run(settings());
    expect(asked.map(({ job, business }) => [job, business])).toEqual(
      ['ban', 'factor', 'provision'].flatMap((job) => businesses.map((each) => [job, each])),
    );
    expect(JSON.parse(out)).toEqual({ owed: 0, businesses: 2 });
    expect(code).toBe(0);
  });

  it("the owner's address is refused under every setting's name, before a job is asked", async () => {
    const wide = [
      ['DATABASE_ADMIN_URL', 'DATABASE_ADMIN_URL does not belong on a hosted worker'],
      ['DATABASE_URL', 'DATABASE_URL opens a login that can do too much'],
      ['DATABASE_LOOKUP_URL', 'DATABASE_LOOKUP_URL opens a login that can do too much'],
    ] as const;
    for (const [name, words] of wide) {
      // oxlint-disable-next-line no-await-in-loop -- one start after another
      const { code, err, asked } = await run(settings({ [name]: ownerUrl() }));
      expect([name, code, asked]).toEqual([name, 2, []]);
      expect(err).toContain(words);
      expect(err).not.toContain(new URL(ownerUrl()).password || 'no password');
      vi.restoreAllMocks();
    }
  });

  it('a login that owns a table, or was given any group but its own, is too wide as well', async () => {
    const role = 'ops_astro_endings_login';
    const cases = [
      [`grant ops_astro_backup to ${role}`, `revoke ops_astro_backup from ${role}`],
      [`grant ops_astro_lookup to ${role}`, `revoke ops_astro_lookup from ${role}`],
      // Neither has a power of its own to name: they are caught as no group of this login's.
      [`grant pg_write_all_data to ${role}`, `revoke pg_write_all_data from ${role}`],
      [`grant ops_astro_mail to ${role}`, `revoke ops_astro_mail from ${role}`],
      [
        `create table public.made_up_owned (n int); alter table public.made_up_owned owner to ${role}`,
        'drop table public.made_up_owned',
      ],
    ] as const;
    for (const [widen, undo] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- one widening after another
      await db.admin.execute(widen);
      try {
        // oxlint-disable-next-line no-await-in-loop -- judged while it is wide
        const { code, asked } = await run(settings());
        expect([widen, code, asked]).toEqual([widen, 2, []]);
      } finally {
        // oxlint-disable-next-line no-await-in-loop -- undone before the next
        await db.admin.execute(undo);
        vi.restoreAllMocks();
      }
    }
  });

  it('a business that can not be asked is a fault; the others go on, and every provision waits', async () => {
    const [broken] = businesses;
    const partly: Database = {
      ...db.app,
      withBusiness: async (business, work, options) => {
        if (business === broken) throw new Error('made-up break');
        return await db.app.withBusiness(business, work, options);
      },
    };
    const asked: Asked[] = [];
    const count = await retryHostedJobs(db.admin, partly, async (request) => {
      asked.push(request as Asked);
      return await Promise.resolve({ ok: true, value: 'done' });
    });
    expect(asked.map(({ job, business }) => [job, business])).toEqual([
      ['ban', businesses[1]],
      ['factor', businesses[1]],
    ]);
    expect(count).toEqual({ owed: 2, faults: 1, businesses: 1 });
  });

  it('no business read, or a lookup login that may not take its role, fails the pass and never says nothing is owed', async () => {
    const empty = await createFreshDatabase({ part: 'endings_empty' });
    try {
      await expect(
        retryHostedJobs(empty.admin, empty.app, () => Promise.reject(new Error('never asked'))),
      ).rejects.toThrow('No businesses were read.');
    } finally {
      await empty.drop();
    }
    // A login that lost its group is narrow, and may not take the lookup's role.
    const [group, role] = ['ops_astro_lookup', 'ops_astro_endings_lookup_login'];
    await db.admin.execute(`revoke ${group} from ${role}`);
    try {
      const { code, out, asked } = await run(settings());
      expect([code, out, asked]).toEqual([1, '', []]);
    } finally {
      await db.admin.execute(`grant ${group} to ${role}`);
      vi.restoreAllMocks();
    }
  });

  it("the worker's own two logins the wrong way round are refused at the start", async () => {
    const swapped = { DATABASE_URL: 'DATABASE_LOOKUP_URL', DATABASE_LOOKUP_URL: 'DATABASE_URL' };
    for (const [name, other] of Object.entries(swapped)) {
      // oxlint-disable-next-line no-await-in-loop -- one start after another
      const { code, err, out, asked } = await run(settings({ [name]: urlFor(other) }));
      expect([name, code, out, asked]).toEqual([name, 2, '', []]);
      expect(err).toContain(`${name} opens a login that can do too much`);
      vi.restoreAllMocks();
    }
  });

  it('a second make changes nothing, and end drops only a login that holds its one group', async () => {
    const lookup = connectAsAdmin(urlFor('DATABASE_LOOKUP_URL'), { source: 'harness' });
    try {
      await expect(
        db.admin.transaction(async (execute) => {
          await makeLogins(execute, addresses);
        }),
      ).rejects.toThrow('is there already');
      // The password in use still opens it, and it holds nothing before it takes its role.
      expect(await lookup.execute('select session_user as me')).toEqual([
        { me: 'ops_astro_endings_lookup_login' },
      ]);
      await expect(lookup.execute('select id from public.businesses')).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await lookup.close();
    }
    await db.admin.execute('grant ops_astro_backup to ops_astro_endings_lookup_login');
    await expect(db.admin.transaction(async (execute) => await endLogins(execute))).rejects.toThrow(
      'holds more than its one group',
    );
    await db.admin.execute('revoke ops_astro_backup from ops_astro_endings_lookup_login');
    expect(ENDINGS_LOGINS.map((login) => login.port)).toEqual([5432, 5432, 5432]);
  });
});
