// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: #1999 D3 in the agent login tool attacked with fixed interleavings: the provider phase beside an accept of its address in another business, either holding the address first, and beside an ending of the operator's sessions, end inside a bound with at most one hold and no provider user on a refusal
/* eslint-disable max-lines, max-lines-per-function -- each schedule keeps its interleaving in one place */
//
// One email, one login in the agent login tool, attacked on separate
// connections with fixed interleavings. The tool's provider phase takes the
// address's lock on its owner transaction, then holds the operator on the
// runtime connection (grants for share, then the session-ending keys shared),
// then asks the lookup on a third connection. An accept in beta of the same
// address takes beta's access lock shared and then the address. Each schedule
// pins who holds the address first and who waits, then lets go, and every act
// must end inside its bound: no deadlock and no hang across the tool's
// connections.

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  acceptInvitation,
  endOtherSessions,
  type FactorProvider,
} from '../../packages/core-commands/src/index.ts';
import { issueGrant } from '../../packages/core-records/src/authority/grants.ts';
import { connect, type Database } from '../../packages/core-records/src/index.ts';
import { connectAsAdmin } from '../../packages/core-records/src/tenancy/database.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { insertActor, insertMembership, insertPerson } from '../identity/fixture.ts';
import {
  actsOf,
  agentOf,
  makeArgs,
  makeWorld,
  mappingsOf,
  runAct,
  type World,
} from './agent-login.fixture.ts';
import { providerUsers } from './agent-login-provider.fixture.ts';

const serverUrl = databaseUrlFromEnvironment();
await import(new URL('../support/pooler-at-loopback.mjs', import.meta.url).href);
Reflect.set(globalThis, Symbol.for('ops-astro.test.plaintext-at-loopback'), true);

let world: World;
let operatorSubject: string;
/** One connection each for the seeding, the accept and the ending: the world's app pool is one. */
const pools = {} as { seeder: Database; accepter: Database; ender: Database };
const users = providerUsers();
const BOUND = 30_000;
const posts = (from: number): string[] =>
  world.provider.calls.slice(from).filter((call) => call === 'POST /admin/users');

/** The work, or a `HUNG` failure naming it once the bound passes. */
async function within<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const hung = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const said = `HUNG: ${what} did not end in ${String(BOUND)} ms`;
      void activity().then(
        (seen) => reject(new Error(`${said}; ${seen}`)),
        () => reject(new Error(said)),
      );
    }, BOUND);
  });
  try {
    return await Promise.race([work, hung]);
  } finally {
    clearTimeout(timer);
  }
}

/** What every other backend of this database is doing and waiting on, for a failure's message. */
async function activity(): Promise<string> {
  const rows = await world.db.admin.execute<Record<string, unknown>>(
    `select a.pid, a.state, a.wait_event_type as type, a.wait_event as event,
            left(regexp_replace(a.query, '\\s+', ' ', 'g'), 140) as query,
            (select string_agg(l.locktype || ':' || coalesce(l.objid::text, l.transactionid::text, ''), ',')
               from pg_locks l where l.pid = a.pid and not l.granted) as waits
       from pg_stat_activity a
      where a.datname = current_database() and a.pid <> pg_backend_pid()`,
  );
  return JSON.stringify(rows);
}

/** Backends of this database waiting on a lock: advisory, or a row's. */
async function waiters(kind: 'advisory' | 'row'): Promise<number> {
  const [row] = await world.db.admin.execute<{ n: number }>(
    `select count(distinct l.pid)::int as n
       from pg_locks l join pg_stat_activity a on a.pid = l.pid
      where not l.granted and a.datname = current_database()
        and case when $1::text = 'advisory' then l.locktype = 'advisory'
                 else l.locktype in ('transactionid', 'tuple') end`,
    [kind],
  );
  return row?.n ?? 0;
}

async function until(kind: 'advisory' | 'row', n: number, step: string): Promise<void> {
  for (let tries = 0; tries < 400; tries += 1) {
    // oxlint-disable-next-line no-await-in-loop -- polled until the schedule's step is reached
    if ((await waiters(kind)) >= n) return;
    // oxlint-disable-next-line no-await-in-loop -- polled until the schedule's step is reached
    await sleep(25);
  }
  throw new Error(`NEVER_WAITED: ${step} (wanted ${String(n)} on ${kind}); ${await activity()}`);
}

interface Held {
  release(): Promise<void>;
}

/** A promise and the call that settles it, for a schedule's gates. */
function deferred(): { readonly promise: Promise<void>; resolve: () => void } {
  const made = { promise: Promise.resolve(), resolve: (): void => {} };
  made.promise = new Promise<void>((resolve) => {
    made.resolve = resolve;
  });
  return made;
}

/** One statement's locks held as the owner on a connection of their own, until released. */
async function holdOpen(sql: string, values: unknown[]): Promise<Held> {
  const plain = (world.env['DATABASE_ADMIN_URL'] ?? '').replace(
    /sslmode=require/u,
    'sslmode=disable',
  );
  const holder = connectAsAdmin(plain, { source: 'harness' });
  const [gate, ready] = [deferred(), deferred()];
  const done = holder.transaction(async (execute) => {
    await execute(sql, values);
    ready.resolve();
    await gate.promise;
  });
  await Promise.race([ready.promise, done]);
  let released = false;
  return {
    release: async () => {
      if (released) return;
      released = true;
      gate.resolve();
      try {
        await done;
      } finally {
        await holder.close();
      }
    },
  };
}

const OPERATOR_GRANTS = `select id from public.grants where subject_id = $1 and collection = 'operations'
   and action = 'manage' and revoked_at is null for update`;
const LOCK = 'select pg_advisory_xact_lock(hashtextextended($1, 0))';

/** A pending invitation in beta to `address`, sent by a beta sharer, and its link's token. */
async function invitedInBeta(address: string): Promise<{ id: string; token: string }> {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest('hex');
  const id = randomUUID();
  await pools.seeder.withBusiness(world.beta, async (tx) => {
    const inviter = await insertPerson(tx, 'Ines Inviter');
    const inviterActor = await insertActor(tx, inviter);
    await insertMembership(tx, inviter);
    const issued = await issueGrant(tx, [{ kind: 'actor', id: inviterActor }], {
      subject: { kind: 'person', id: inviter },
      scope: { kind: 'business', id: null },
      collection: 'access',
      action: 'share',
      parentGrantId: null,
      grantedByActorId: inviterActor,
    });
    if (!issued.ok) throw new Error('the beta sharer grant was refused');
    const invitee = await insertPerson(tx, 'Ivy Invitee');
    await tx.query(
      `insert into invitations
         (business_id, id, person_id, role_key, address, expires_at, created_by_actor_id)
       values ($1, $2, $3, 'member', $4, now() + interval '7 days', $5)`,
      [world.beta, id, invitee, address, inviterActor],
    );
    await tx.query(
      `insert into enrolment_tokens (business_id, id, invitation_id, token_hash, expires_at)
       values ($1, gen_random_uuid(), $2, $3, now() + interval '7 days')`,
      [world.beta, id, hash],
    );
  });
  return { id, token };
}

/** Beta's working logins for `address`: a confirmed address with an active mapping. */
async function betaLogins(address: string): Promise<number> {
  const [row] = await world.db.admin.execute<{ n: number }>(
    `select count(*)::int as n from person_identifiers p
       join person_logins pl on pl.business_id = p.business_id
                            and pl.person_id = p.person_id and pl.active
      where p.business_id = $1 and p.kind = 'email' and p.review_state = 'confirmed'
        and p.value = $2`,
    [world.beta, address],
  );
  return row?.n ?? 0;
}

const signOutOnly = {
  signOut: async () => await Promise.resolve({ ok: true as const, value: undefined }),
} as unknown as FactorProvider;

/** The operator ending their other sessions, in alpha, as the account door serves it. */
const endOthers = async () =>
  await endOtherSessions(
    {
      database: pools.ender,
      businessId: world.alpha,
      presented: {
        provider: 'supabase',
        subject: operatorSubject,
        sessionId: world.operatorSession,
        assurance: {
          level: 'aal2',
          signedInAt: Math.floor(Date.now() / 1000),
          factorAt: Math.floor(Date.now() / 1000),
        },
      },
      accessToken: world.env['OPS_ASTRO_TOKEN'] ?? '',
    },
    {},
    signOutOnly,
  );

const fresh = (): string => `helper-${randomBytes(4).toString('hex')}`;

describe.skipIf(serverUrl === undefined)('agent login: one email, one login under attack', () => {
  beforeAll(async () => {
    world = await makeWorld(serverUrl ?? '', users.handle);
    users.world = world;
    for (const name of ['seeder', 'accepter', 'ender'] as const)
      pools[name] = connect(world.db.appUrl);
    const [row] = await world.db.admin.execute<{ subject: string }>(
      `select l.subject from public.logins l
         join public.person_logins pl on pl.business_id = l.business_id and pl.login_id = l.id
        where pl.person_id = $1`,
      [world.operatorPerson],
    );
    operatorSubject = row?.subject ?? '';
  }, 60_000);
  afterAll(async () => {
    await Promise.all(Object.values(pools).map(async (pool) => await pool.close()));
    await world?.close();
  });

  it('the provider phase holding the address while its operator hold waits, beside an accept in beta of that address, refuses the make with no provider user and seats beta', async () => {
    const agent = await agentOf(world);
    const local = fresh();
    const address = `${local}+g1@example.test`;
    const beta = await invitedInBeta(address);
    const calls = world.provider.calls.length;
    let grants: Held | undefined;
    try {
      const make = runAct(world, {
        args: makeArgs(agent, `${local}@example.test`),
        at: async (point) => {
          if (point === 'reserved')
            grants = await holdOpen(OPERATOR_GRANTS, [world.operatorPerson]);
        },
      });
      await until('row', 1, "the provider phase's operator hold waits on the grant");
      const accepting = acceptInvitation(pools.accepter, beta.token);
      await until('advisory', 1, 'the accept waits on the address');
      await grants?.release();
      const [made, accepted] = await within(Promise.all([make, accepting]), 'make beside accept');
      expect(made.status).toBe(1);
      expect(made.printed).toContain('LOGIN_HELD_ELSEWHERE');
      expect(accepted).toStrictEqual({ ok: true });
    } finally {
      await grants?.release();
    }
    expect(posts(calls)).toStrictEqual([]);
    expect(await mappingsOf(world, agent)).toHaveLength(0);
    expect(await actsOf(world, agent)).toMatchObject([
      { phase: 'reserved', provider_subject: null },
    ]);
    expect(await betaLogins(address)).toBe(1);
  }, 150_000);

  it('an accept in beta holding the address, beside the provider phase of a make whose address differs only in case, makes the phase wait on the same lock and refuses it with no provider user', async () => {
    const agent = await agentOf(world);
    const local = fresh();
    const address = `${local}+g1@example.test`;
    const beta = await invitedInBeta(address);
    const calls = world.provider.calls.length;
    const row = await holdOpen('select id from public.invitations where id = $1 for update', [
      beta.id,
    ]);
    try {
      const accepting = acceptInvitation(pools.accepter, beta.token);
      await until('row', 1, 'the accept holds the address');
      const make = runAct(world, {
        args: makeArgs(agent, `${local.toUpperCase()}@Example.TEST`),
      });
      await until('advisory', 1, 'the provider phase waits on the address');
      await row.release();
      const [accepted, made] = await within(Promise.all([accepting, make]), 'accept beside make');
      expect(accepted).toStrictEqual({ ok: true });
      expect(made.status).toBe(1);
      expect(made.printed).toContain('LOGIN_HELD_ELSEWHERE');
    } finally {
      await row.release();
    }
    expect(posts(calls)).toStrictEqual([]);
    expect(await mappingsOf(world, agent)).toHaveLength(0);
    expect(await betaLogins(address)).toBe(1);
  }, 150_000);

  it("an ending of the operator's sessions in progress while the provider phase holds the address, with an accept and a second ending queued behind, ends every act inside the bound", async () => {
    const agent = await agentOf(world);
    const local = fresh();
    const address = `${local}+g1@example.test`;
    const beta = await invitedInBeta(address);
    const calls = world.provider.calls.length;
    let ending: Held | undefined;
    try {
      const make = runAct(world, {
        args: makeArgs(agent, `${local}@example.test`),
        at: async (point) => {
          if (point === 'reserved')
            ending = await holdOpen(LOCK, [`session-ending:subject:${operatorSubject}`]);
        },
      });
      await until('advisory', 1, "the provider phase's operator hold waits on the ending key");
      const accepting = acceptInvitation(pools.accepter, beta.token);
      await until('advisory', 2, 'the accept waits on the address');
      const endingOthers = endOthers();
      const endingSaid = { value: 'pending' as unknown };
      void endingOthers.then((value) => (endingSaid.value = value));
      await until('advisory', 3, 'a real ending waits on the ending key').catch((error: Error) => {
        throw new Error(`${error.message}; ending=${JSON.stringify(endingSaid.value)}`);
      });
      await ending?.release();
      const [made, accepted, ended] = await within(
        Promise.all([make, accepting, endingOthers]),
        'make, accept and ending',
      );
      expect(made.status).toBe(1);
      expect(made.printed).toContain('LOGIN_HELD_ELSEWHERE');
      expect(accepted).toStrictEqual({ ok: true });
      expect(ended).toMatchObject({ signedOutAtProvider: true });
    } finally {
      await ending?.release();
    }
    expect(posts(calls)).toStrictEqual([]);
    expect(await betaLogins(address)).toBe(1);
  }, 150_000);

  it("the provider phase holding the address and the operator hold, beside a real ending of the operator's other sessions and an accept in beta of that address queued behind it, ends every act inside the bound", async () => {
    const agent = await agentOf(world);
    const local = fresh();
    const address = `${local}+g1@example.test`;
    const [reached, proceed] = [deferred(), deferred()];
    const make = runAct(world, {
      args: makeArgs(agent, `${local}@example.test`),
      at: async (point) => {
        if (point !== 'provider') return;
        reached.resolve();
        await proceed.promise;
      },
    });
    try {
      await within(Promise.race([reached.promise, make]), 'reaching the provider');
      const endingOthers = endOthers();
      const endingSaid = { value: 'pending' as unknown };
      void endingOthers.then((value) => (endingSaid.value = value));
      await until('advisory', 1, 'the ending waits on the operator hold').catch((error: Error) => {
        throw new Error(`${error.message}; ending=${JSON.stringify(endingSaid.value)}`);
      });
      // Beta invites the address while the phase holds it: an agent's address is not counted.
      const beta = await within(invitedInBeta(address), 'inviting in beta beside the held phase');
      const accepting = acceptInvitation(pools.accepter, beta.token);
      await until('advisory', 2, 'the accept waits on the address');
      proceed.resolve();
      const [made, ended, accepted] = await within(
        Promise.all([make, endingOthers, accepting]),
        'make, ending and accept',
      );
      expect(made.status).toBe(0);
      expect(ended).toMatchObject({ signedOutAtProvider: true });
      expect(accepted).toStrictEqual({ ok: true });
    } finally {
      proceed.resolve();
    }
    expect(await mappingsOf(world, agent)).toHaveLength(1);
  }, 150_000);
});
