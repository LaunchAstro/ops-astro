// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines, max-lines-per-function, no-await-in-loop -- each schedule keeps its interleaving in one place, on two connections */
//
// A client's login attacked on separate connections with fixed
// interleavings: the client's row is held from a third connection, the
// leader is started and seen waiting on it, the follower is started and seen
// waiting behind the leader, and only then is the row let go. After each,
// the client has at most one live login or invitation, one token made at most
// one login, a revoke that committed first left no login, and every act ended
// inside its bound (no deadlock, no hang).

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { mountEnrolment } from '../../apps/api/enrolment.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { connect, type Database } from '../../packages/core-records/src/index.ts';
import type { Member } from '../commands/fixture.ts';
import {
  c,
  codeOf,
  grantsOf,
  invitedLogin,
  newContact,
  noDatabase,
  placed,
  send,
  useClientLoginWorld,
  w,
  type Placed,
} from './c39-c-world.ts';
import { invite, linkIn } from './c39-t-world.ts';
import { latch, one } from './enrolment-accept-world.ts';
import { Hono } from 'hono';

useClientLoginWorld();

const BOUND = 20_000;

async function within<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const hung = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`HUNG: ${what} did not end in ${String(BOUND)} ms`)),
      BOUND,
    );
  });
  try {
    return await Promise.race([work, hung]);
  } finally {
    clearTimeout(timer);
  }
}

/** Backends of this database waiting on a lock: advisory, or a row's. */
async function waiters(kind: 'advisory' | 'row'): Promise<number> {
  const [row] = await w.db.admin.execute<{ n: number }>(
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
    if ((await waiters(kind)) >= n) return;
    await delay(25);
  }
  throw new Error(`NEVER_WAITED: ${step} (wanted ${String(n)} on ${kind})`);
}

interface Held {
  release(): Promise<void>;
}

/** One statement's locks held in `business` on a connection of its own, until released. */
async function holding(business: string, sql: string, values: unknown[]): Promise<Held> {
  const db = connect(w.db.appUrl);
  const [gate, ready] = [latch(), latch()];
  const done = db.withBusiness(business, async (tx) => {
    await tx.query(sql, values);
    ready.open();
    await gate.opened;
  });
  await Promise.race([ready.opened, done]);
  return {
    release: async () => {
      gate.open();
      try {
        await done;
      } finally {
        await db.close();
      }
    },
  };
}

const clientRow = async (at: Placed): Promise<Held> =>
  await holding(
    at.business,
    'select id from clients where business_id = $1 and id = $2 for update',
    [at.business, at.clientId],
  );

const addressKey = async (business: string, address: string): Promise<Held> =>
  await holding(business, 'select pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `login-address:${address}`,
  ]);

/** A command as a person, on its own connection. */
async function act(
  database: Database,
  business: string,
  who: Member,
  command: string,
  body: Readonly<Record<string, unknown>>,
): Promise<CommandResult> {
  return await executeCommand(database, business, who.presented, 'api', {
    command,
    operationId: randomUUID(),
    ...body,
  } as never);
}

/** The enrolment route on its own connection: the status it answers. */
async function enrolOn(database: Database, token: string): Promise<number> {
  const server = new Hono();
  mountEnrolment(server, database);
  const answer = await server.fetch(
    new Request('http://api.test/api/enrol', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    }),
  );
  return answer.status;
}

/** Two connections of their own for the two acts, closed after. */
async function twoConnections<T>(work: (a: Database, b: Database) => Promise<T>): Promise<T> {
  const [a, b] = [connect(w.db.appUrl), connect(w.db.appUrl)];
  try {
    return await work(a, b);
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
}

/** The client's live logins and invitations, and the logins its contacts hold. */
async function liveAt(clientId: string): Promise<{ live: number; logins: number }> {
  return await one(
    `select (select count(*)::int from invitations where client_id = $1
                and (state = 'pending' or (state = 'accepted' and login_ended_at is null))) as live,
            (select count(*)::int from login_provisions p
               join invitations i on i.business_id = p.business_id and i.id = p.invitation_id
              where i.client_id = $1) as logins`,
    [clientId],
  );
}

describe.skipIf(noDatabase)("a client's login raced", () => {
  it('accept against revoke, the accept first: the revoke ends the login it made', async () => {
    const at = await placed();
    const { token } = await invitedLogin(at);
    await twoConnections(async (a, b) => {
      const row = await clientRow(at);
      const accepting = enrolOn(a, token);
      await until('row', 1, 'the accept waits on the client row');
      const revoking = act(b, at.business, c.admin, 'client_login.revoke', {
        clientId: at.clientId,
      });
      await until('advisory', 1, 'the revoke waits on the access lock');
      await row.release();
      expect(await within(accepting, 'accept')).toBe(200);
      expect(codeOf(await within(revoking, 'revoke'))).toBe('applied');
    });
    expect(await liveAt(at.clientId)).toStrictEqual({ live: 0, logins: 1 });
    expect(await grantsOf(at.personId)).toStrictEqual([]);
  });

  it('accept against revoke, the revoke first: the link is dead and nothing is seated', async () => {
    const at = await placed();
    const { token } = await invitedLogin(at);
    await twoConnections(async (a, b) => {
      const row = await clientRow(at);
      const revoking = act(b, at.business, c.admin, 'client_login.revoke', {
        clientId: at.clientId,
      });
      await until('row', 1, 'the revoke waits on the client row');
      const accepting = enrolOn(a, token);
      await until('advisory', 1, 'the accept waits on the access lock');
      await row.release();
      expect(codeOf(await within(revoking, 'revoke'))).toBe('applied');
      expect(await within(accepting, 'accept')).toBe(401);
    });
    expect(await liveAt(at.clientId)).toStrictEqual({ live: 0, logins: 0 });
    expect(await grantsOf(at.personId)).toStrictEqual([]);
  });

  it('two accepts of one token: one login, the other the dead-link answer', async () => {
    const at = await placed();
    const { token } = await invitedLogin(at);
    const statuses = await twoConnections(async (a, b) => {
      const row = await clientRow(at);
      const first = enrolOn(a, token);
      await until('row', 1, 'the first accept waits on the client row');
      const second = enrolOn(b, token);
      await until('advisory', 1, 'the second accept waits on the address');
      await row.release();
      return [await within(first, 'first accept'), await within(second, 'second accept')];
    });
    expect(statuses).toStrictEqual([200, 401]);
    expect(await liveAt(at.clientId)).toStrictEqual({ live: 1, logins: 1 });
    expect(await grantsOf(at.personId)).toHaveLength(2);
  });

  it('two invitations for one client at once: one pending, the other refused as taken', async () => {
    const at = await placed();
    const another = await newContact(w.alpha, at.clientId);
    const codes = await twoConnections(async (a, b) => {
      const row = await clientRow(at);
      const first = act(a, at.business, c.admin, 'client_login.invite', {
        clientId: at.clientId,
        contactRecordId: at.personId,
      });
      await until('row', 1, 'the first invite waits on the client row');
      const second = act(b, at.business, c.admin, 'client_login.invite', {
        clientId: at.clientId,
        contactRecordId: another,
      });
      await until('row', 2, 'the second invite waits on the client row');
      await row.release();
      return [
        codeOf(await within(first, 'first invite')),
        codeOf(await within(second, 'second invite')),
      ];
    });
    expect(codes.toSorted()).toStrictEqual(['CLIENT_LOGIN_TAKEN', 'applied']);
    expect(await liveAt(at.clientId)).toStrictEqual({ live: 1, logins: 0 });
  });

  it('an invite against its address being accepted in another business: one business holds it', async () => {
    const address = `raced-${randomUUID().slice(0, 8)}@example.test`;
    const bravoId = await invite(c.bravoAdmin, address);
    expect(await send(bravoId, w.bravo)).toMatchObject({ ok: true });
    const bravoToken = linkIn(w.provider.outbox.at(-1)?.body).token;
    const at = await placed();
    const personId = await newContact(w.alpha, at.clientId, address);
    const outcome = await twoConnections(async (a, b) => {
      const key = await addressKey(w.alpha, address);
      const accepting = enrolOn(a, bravoToken);
      await until('advisory', 1, 'the accept waits on the address');
      const inviting = act(b, at.business, c.admin, 'client_login.invite', {
        clientId: at.clientId,
        contactRecordId: personId,
      });
      await until('advisory', 2, 'the invite waits on the address');
      await key.release();
      return {
        accepted: await within(accepting, 'accept elsewhere'),
        invited: codeOf(await within(inviting, 'invite')),
      };
    });
    // The bravo invitation already held the address, so whichever ran first, alpha is refused.
    expect(outcome).toStrictEqual({ accepted: 200, invited: 'LOGIN_HELD_ELSEWHERE' });
    expect(await liveAt(at.clientId)).toStrictEqual({ live: 0, logins: 0 });
  });

  it('an invite against a new invitation for its address in another business: exactly one holds it', async () => {
    const address = `raced-${randomUUID().slice(0, 8)}@example.test`;
    const at = await placed();
    const personId = await newContact(w.alpha, at.clientId, address);
    const codes = await twoConnections(async (a, b) => {
      const key = await addressKey(w.alpha, address);
      const inviting = act(a, at.business, c.admin, 'client_login.invite', {
        clientId: at.clientId,
        contactRecordId: personId,
      });
      await until('advisory', 1, 'the invite waits on the address');
      const creating = act(b, w.bravo, c.bravoAdmin, 'invitation.create', {
        name: 'Bo Elsewhere',
        email: address,
        role: 'member',
      });
      await until('advisory', 2, 'the other business waits on the address');
      await key.release();
      return [codeOf(await within(inviting, 'invite')), codeOf(await within(creating, 'create'))];
    });
    expect(codes.toSorted()).toStrictEqual(['LOGIN_HELD_ELSEWHERE', 'applied']);
    const held = await one<{ n: number }>(
      "select count(*)::int as n from invitations where address = $1 and state = 'pending'",
      [address],
    );
    expect(held.n).toBe(1);
  });
});
