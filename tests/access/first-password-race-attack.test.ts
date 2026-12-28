// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: First-password link race attack: held schedules over owe, mint, mail and spend, a password set by a reset against a replacement mint, client revokes, the email ceiling
/* eslint-disable max-lines-per-function, max-lines -- each schedule keeps its steps in one place */
//
// Attacks on the first-password link's concurrency, each schedule on
// connections of its own (one connection per pool), its locks held by a latch
// and its waits read from `pg_stat_activity` and `pg_locks`. A probe that
// holds passes; one that breaks fails, its expectation the behaviour the link
// promises.
//
// Mints racing mints: two passes replacing one refused mail, a settle's stamp
// against a pass, two passes at the five-token cap. A password set by another
// token against a mint of the link. A client login's revoke before the ask,
// between the ask and custody's admission, during the held admission, and
// after the mail. An invitation's resend against its accept, in both orders.
// Two links racing for the last place under `email.send`'s ceiling, and a
// second pass while a mail is asked with no outcome yet.

import { randomBytes, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountEnrolment } from '../../apps/api/enrolment.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { settleLoginProvisions } from '../../packages/core-commands/src/index.ts';
import type { LoginProvider } from '../../packages/core-commands/src/index.ts';
import {
  deliverOwedPasswordLinks,
  type Admit,
  type Custody,
} from '../../packages/core-custody/src/index.ts';
import { sendOwedPasswordLink } from '../../packages/core-custody/src/broker-password-link.ts';
import { connect, type Database } from '../../packages/core-records/src/index.ts';
import type { Member } from '../commands/fixture.ts';
import { linkIn } from './c39-t-world.ts';
import {
  addressFor,
  as,
  c,
  codeOf,
  noDatabase,
  ownerOf,
  send,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';
import { latch, one } from './enrolment-accept-world.ts';
import {
  attemptsOf,
  clientAccepted,
  heardFor,
  linksOf,
  made,
  maker,
  MAIL,
  pass,
  mailedLinkIn,
  sha256,
  teamAccepted,
  timing,
  tokensOf,
  workerOf,
  type Accepted,
} from './first-password-world.ts';
import { askedFor, setWith, usePasswordRoute } from './first-password-route.ts';

useClientLoginWorld();
usePasswordRoute();

afterEach(() => {
  vi.restoreAllMocks();
});

/** One statement held in a transaction of its own until `release`. */
async function holding(business: string, sql: string, values: unknown[]) {
  const holder = connect(w.db.appUrl);
  const taken = latch();
  const release = latch();
  const held = holder.withBusiness(business, async (tx) => {
    await tx.query(sql, values);
    taken.open();
    await release.opened;
  });
  await taken.opened;
  return {
    release: async () => {
      release.open();
      await held;
      await holder.close();
    },
  };
}

/** The owed link held as a send's ask holds it: its provision's row, `for update`. */
const holdingLink = async (accepted: Accepted) =>
  await holding(accepted.business, 'select id from login_provisions where id = $1 for update', [
    accepted.provision,
  ]);

/** How many backends wait on a lock while running a statement that names `text`. */
const waitingOn = async (text: string): Promise<number> =>
  (
    await one<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where wait_event_type = 'Lock' and datname = current_database() and query like $1`,
      [`%${text}%`],
    )
  ).n;

/** How many advisory lock requests wait: the access lock, the chain, a limit. */
const waitingOnAdvisory = async (): Promise<number> =>
  (
    await one<{ n: number }>(
      `select count(*)::int as n from pg_locks
        where locktype = 'advisory' and not granted
          and database = (select oid from pg_database where datname = current_database())`,
      [],
    )
  ).n;

/** How many backends wait on any lock. */
const waitingAtAll = async (): Promise<number> =>
  (
    await one<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where wait_event_type = 'Lock' and datname = current_database()`,
      [],
    )
  ).n;

/** Run `work` with two connections of its own, each closed after. */
async function onOwn<T>(work: (a: Database, b: Database) => Promise<T>): Promise<T> {
  const a = connect(w.db.appUrl);
  const b = connect(w.db.appUrl);
  try {
    return await work(a, b);
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
}

/** A worker, after a pass of its own has mailed every link earlier cases left owed. */
async function drained(): Promise<string> {
  const worker = await workerOf();
  expect(await pass(worker)).toMatchObject({ ok: true });
  return worker;
}

/** A custody that refuses every send before reaching the provider. */
const refusing: Custody = {
  ...w.custody,
  dispatch: async () => await Promise.resolve({ kind: 'refused', started: false, code: 'X' }),
};

/** A pass on `database` through `custody`. */
const passThrough = async (database: Database, worker: string, custody: Custody) =>
  await deliverOwedPasswordLinks(database, w.alpha, worker, {
    ...timing(),
    broker: { ...w.broker, custody },
  });

const live = async (accepted: Accepted): Promise<number> =>
  (await tokensOf(accepted)).filter((token) => !token.spent).length;

/** A made teammate whose first mail custody refused: one token, unspent, provably never sent. */
async function refusedTeammate(worker: string): Promise<Accepted> {
  const team = await teamAccepted();
  await made(team);
  await passThrough(w.db.app, worker, refusing);
  expect(await attemptsOf(team)).toStrictEqual(['asked', 'failed']);
  return team;
}

/** The link id of a provision. */
const linkOf = async (accepted: Accepted): Promise<string> =>
  (
    await one<{ id: string }>('select id from first_password_links where provision_id = $1', [
      accepted.provision,
    ])
  ).id;

/** The one link token of a login, by id. */
const linkTokenOf = async (accepted: Accepted): Promise<string> =>
  (
    await one<{ id: string }>(
      'select id from password_reset_tokens where login_id = $1 and link_id is not null',
      [accepted.login],
    )
  ).id;

/** A password reset token (C40's, 30 minutes) for the login, as a forgotten-password request mints. */
async function resetTokenFor(accepted: Accepted): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await w.db.admin.execute(
    `insert into password_reset_tokens (business_id, id, login_id, token_hash, expires_at)
     values ($1, $2, $3, $4, now() + interval '20 minutes')`,
    [accepted.business, randomUUID(), accepted.login, sha256(token)],
  );
  return token;
}

/** The login's live tokens of every kind. */
const liveTokensOfLogin = async (accepted: Accepted): Promise<number> =>
  (
    await one<{ n: number }>(
      `select count(*)::int as n from password_reset_tokens
        where login_id = $1 and spent_at is null and expires_at > now()`,
      [accepted.login],
    )
  ).n;

/** `command` as `who`, on `database`. */
const actOn = async (
  database: Database,
  who: Member,
  business: string,
  command: string,
  body: Record<string, unknown>,
) =>
  codeOf(
    await executeCommand(database, business, who.presented, 'api', {
      command,
      operationId: randomUUID(),
      ...body,
    } as never),
  );

const revoked = async (client: Accepted, database: Database = w.db.app): Promise<string> =>
  await actOn(database, ownerOf(client.business), client.business, 'client_login.revoke', {
    clientId: client.clientId,
  });

describe.skipIf(noDatabase)('attacks on the first-password link under concurrency', () => {
  // Schedule 1: two mints for one login at once.

  it('mints one replacement and sends one mail when two passes race to replace a refused mail', async () => {
    const worker = await drained();
    const team = await refusedTeammate(worker);
    const from = w.provider.received.length;
    const link = await holdingLink(team);
    const emails = await onOwn(async (a, b) => {
      const passes = Promise.all([pass(worker, w.alpha, a), pass(worker, w.alpha, b)]);
      await expect.poll(async () => await waitingOn('first_password_links')).toBe(2);
      await link.release();
      return (await passes).map((done) => (done.ok ? done.emails : -1));
    });
    expect(emails.toSorted()).toStrictEqual([0, 1]);
    expect(heardFor(team.address, from)).toHaveLength(1);
    expect(await tokensOf(team)).toMatchObject([{ spent: true }, { spent: false }]);
    expect(await attemptsOf(team)).toStrictEqual(['asked', 'failed', 'asked', 'accepted']);
  });

  it('mails nothing while a settle stamping the provision waits, and the link once the stamp commits', async () => {
    const worker = await drained();
    const team = await teamAccepted();
    const asked = latch();
    const answer = latch();
    const slow: LoginProvider = {
      ...maker().provider,
      createUser: async () => {
        asked.open();
        await answer.opened;
        return { ok: true, value: 'made' };
      },
    };
    const from = w.provider.received.length;
    await onOwn(async (settler, unit) => {
      const settling = settleLoginProvisions(settler, team.business, slow, {
        only: [team.provision],
      });
      await asked.opened;
      const row = await holdingLink(team);
      answer.open();
      await expect.poll(async () => await waitingOn('login_provisions')).toBe(1);
      expect(await pass(worker, w.alpha, unit)).toStrictEqual({ ok: true, emails: 0 });
      await row.release();
      await settling;
    });
    expect(await linksOf(team)).toBe(1);
    expect(await pass(worker)).toStrictEqual({ ok: true, emails: 1 });
    expect(heardFor(team.address, from)).toHaveLength(1);
  });

  it('mints the fifth token once when two refused passes race at the cap', async () => {
    const worker = await drained();
    const team = await refusedTeammate(worker);
    for (let round = 0; round < 3; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one pass after another
      await passThrough(w.db.app, worker, refusing);
    }
    expect(await tokensOf(team)).toHaveLength(4);
    const link = await holdingLink(team);
    await onOwn(async (a, b) => {
      const passes = Promise.all([
        passThrough(a, worker, refusing),
        passThrough(b, worker, refusing),
      ]);
      await expect.poll(async () => await waitingOn('first_password_links')).toBe(2);
      await link.release();
      await passes;
    });
    expect(await tokensOf(team)).toHaveLength(5);
    expect(await live(team)).toBe(1);
  });

  // Schedule 2: a spend against a mint of the same link.

  it('leaves no live token once a reset that waited on the old link token sets the password before a replacement mints', async () => {
    const worker = await drained();
    const team = await refusedTeammate(worker);
    const reset = await resetTokenFor(team);
    const from = w.provider.received.length;
    const old = await holding(
      w.alpha,
      'select id from password_reset_tokens where id = $1 for update',
      [await linkTokenOf(team)],
    );
    await onOwn(async (unit) => {
      const spending = setWith(reset);
      await expect.poll(async () => await waitingOn('password_reset_tokens')).toBe(1);
      const passing = pass(worker, w.alpha, unit);
      // The pass waits too: on the login's lock, which the waiting reset holds.
      await expect.poll(waitingAtAll).toBe(2);
      await old.release();
      expect(await spending).toStrictEqual({ status: 200, body: { passwordSet: true } });
      await passing;
    });
    // Every live token of the login is spent by a password set; none outlives it.
    expect(await liveTokensOfLogin(team)).toBe(0);
    expect(heardFor(team.address, from)).toStrictEqual([]);
  });

  it('leaves no live token when a replacement mint commits while a reset waits on the old link token', async () => {
    const worker = await drained();
    const team = await refusedTeammate(worker);
    const reset = await resetTokenFor(team);
    // The login's row held, so the mint stops at its new token's key check, the old token spent
    // and locked by it, its transaction open.
    const login = await holding(w.alpha, 'select id from logins where id = $1 for update', [
      team.login,
    ]);
    await onOwn(async (unit) => {
      const passing = pass(worker, w.alpha, unit);
      await expect
        .poll(async () => await waitingOn('insert into public.password_reset_tokens'))
        .toBe(1);
      const spending = setWith(reset);
      // The reset waits too: on the login's lock, which the waiting mint holds.
      await expect.poll(waitingAtAll).toBe(2);
      await login.release();
      await passing;
      expect(await spending).toStrictEqual({ status: 200, body: { passwordSet: true } });
    });
    expect(await liveTokensOfLogin(team)).toBe(0);
  });

  it('mails no new first-password link once a reset token has set the password', async () => {
    const worker = await drained();
    const team = await refusedTeammate(worker);
    expect(await setWith(await resetTokenFor(team))).toStrictEqual({
      status: 200,
      body: { passwordSet: true },
    });
    const from = w.provider.received.length;
    expect(await pass(worker)).toStrictEqual({ ok: true, emails: 0 });
    expect(heardFor(team.address, from)).toStrictEqual([]);
    expect(await liveTokensOfLogin(team)).toBe(0);
  });

  it('refuses the old link token once a replacement was minted, with the new one setting the password', async () => {
    const worker = await drained();
    const team = await refusedTeammate(worker);
    // The refused token, as if it had leaked: it must never set the password once replaced.
    const leaked = randomBytes(32).toString('base64url');
    await w.db.admin.execute('update password_reset_tokens set token_hash = $2 where id = $1', [
      await linkTokenOf(team),
      sha256(leaked),
    ]);
    const from = w.provider.received.length;
    const row = await holding(
      w.alpha,
      'select id from password_reset_tokens where id = $1 for update',
      [await linkTokenOf(team)],
    );
    await onOwn(async (unit) => {
      const passing = pass(worker, w.alpha, unit);
      await expect.poll(async () => await waitingOn('password_reset_tokens')).toBe(1);
      const spending = setWith(leaked);
      // Either the spend waits on the same row, or it was refused already.
      await row.release();
      expect(await passing).toStrictEqual({ ok: true, emails: 1 });
      expect(await spending).toStrictEqual({ status: 401, body: { code: 'RESET_LINK_INVALID' } });
    });
    const { token } = mailedLinkIn(heardFor(team.address, from)[0]);
    expect(await setWith(token)).toStrictEqual({ status: 200, body: { passwordSet: true } });
  });

  // Schedule 3: a client login's revoke at every point of the mail, and a spend after it.

  it('mints nothing when a client login is revoked while the pass waits on its link', async () => {
    const worker = await drained();
    const client = await clientAccepted();
    await made(client);
    const link = await holdingLink(client);
    await onOwn(async (unit) => {
      const passing = pass(worker, w.alpha, unit);
      await expect.poll(async () => await waitingOn('first_password_links')).toBe(1);
      expect(await revoked(client)).toBe('applied');
      await link.release();
      expect(await passing).toStrictEqual({ ok: true, emails: 0 });
    });
    expect(await tokensOf(client)).toStrictEqual([]);
  });

  it('sends nothing when a client login is revoked between the ask and custody admitting the mail', async () => {
    const worker = await drained();
    const client = await clientAccepted();
    await made(client);
    const from = w.provider.received.length;
    const custody: Custody = {
      ...w.custody,
      dispatch: async (ref, request, onPiece, admit, handoff) => {
        expect(await revoked(client)).toBe('applied');
        return await w.custody.dispatch(ref, request, onPiece, admit, handoff);
      },
    };
    expect(await passThrough(w.db.app, worker, custody)).toMatchObject({ ok: true });
    expect(heardFor(client.address, from)).toStrictEqual([]);
    expect(await attemptsOf(client)).toStrictEqual(['asked', 'failed']);
    expect(await pass(worker)).toStrictEqual({ ok: true, emails: 0 });
  });

  it('holds a client revoke until custody has the admitted mail, and then refuses its link', async () => {
    const worker = await drained();
    const client = await clientAccepted();
    await made(client);
    const from = w.provider.received.length;
    let revoking: Promise<string> = Promise.resolve('');
    const custody: Custody = {
      ...w.custody,
      dispatch: async (ref, request, onPiece, admit, handoff) => {
        const held: Admit | undefined =
          admit === undefined
            ? undefined
            : async () => {
                const admission = await admit();
                const before = await waitingOnAdvisory();
                revoking = revoked(client);
                await expect.poll(waitingOnAdvisory).toBeGreaterThan(before);
                return admission;
              };
        return await w.custody.dispatch(ref, request, onPiece, held, handoff);
      },
    };
    await onOwn(async (unit) => {
      expect(await passThrough(unit, worker, custody)).toStrictEqual({ ok: true, emails: 1 });
    });
    expect(await revoking).toBe('applied');
    const { token } = mailedLinkIn(heardFor(client.address, from)[0]);
    expect(await setWith(token)).toStrictEqual({
      status: 401,
      body: { code: 'RESET_LINK_INVALID' },
    });
    expect(askedFor(client.subject)).toStrictEqual([]);
  });

  it('refuses a client spend that waited on the access lock behind a revoke, asking the provider nothing', async () => {
    const worker = await drained();
    const client = await clientAccepted();
    await made(client);
    const from = w.provider.received.length;
    expect(await pass(worker)).toStrictEqual({ ok: true, emails: 1 });
    const { token } = mailedLinkIn(heardFor(client.address, from)[0]);
    // The access lock held exclusive, as a revoke's door holds it, so the spend queues behind it.
    const door = await holding(w.alpha, 'select pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `access:${w.alpha}`,
    ]);
    const spending = setWith(token);
    await expect.poll(waitingOnAdvisory).toBe(1);
    const revoking = onOwn(async (own) => await revoked(client, own));
    await expect.poll(waitingOnAdvisory).toBe(2);
    await door.release();
    const [spent, ended] = await Promise.all([spending, revoking]);
    // Either order is safe: a spend first sets the password before the revoke; a revoke first
    // refuses it. What must never happen is a set after the revoke committed.
    if (spent.status === 200) expect(askedFor(client.subject)).toHaveLength(1);
    else {
      expect(spent).toStrictEqual({ status: 401, body: { code: 'RESET_LINK_INVALID' } });
      expect(askedFor(client.subject)).toStrictEqual([]);
    }
    expect(ended).toBe('applied');
  });

  it('refuses a client spend after the revoke committed', async () => {
    const worker = await drained();
    const client = await clientAccepted();
    await made(client);
    const from = w.provider.received.length;
    expect(await pass(worker)).toStrictEqual({ ok: true, emails: 1 });
    const { token } = mailedLinkIn(heardFor(client.address, from)[0]);
    expect(await revoked(client)).toBe('applied');
    expect(await setWith(token)).toStrictEqual({
      status: 401,
      body: { code: 'RESET_LINK_INVALID' },
    });
    expect(askedFor(client.subject)).toStrictEqual([]);
  });

  // Schedule 4: an invitation's resend against its accept, each order held on the invitation row.

  it.each(['accept first', 'resend first'] as const)(
    'makes one login owed one link when a resend and an accept queue on the invitation (%s)',
    async (order) => {
      const address = addressFor('resend-accept');
      const created = await as(c.admin, 'invitation.create', {
        name: 'Rae Racer',
        email: address,
        role: 'member',
      });
      const invitationId = String((created as { recordId?: unknown }).recordId);
      expect(await send(invitationId)).toMatchObject({ ok: true });
      const { token } = linkIn(w.provider.outbox.at(-1)?.body);
      const row = await holding(w.alpha, 'select id from invitations where id = $1 for update', [
        invitationId,
      ]);
      const [accepted, resent] = await onOwn(async (acceptDb, resendDb) => {
        const route = new Hono();
        mountEnrolment(route, acceptDb);
        const accept = async () => {
          const answer = await route.fetch(
            new Request('http://api.test/api/enrol', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ token }),
            }),
          );
          return answer.status;
        };
        const resend = async () =>
          await actOn(resendDb, c.admin, w.alpha, 'invitation.resend', { invitationId });
        let accepting: Promise<number>;
        let resending: Promise<string>;
        if (order === 'accept first') {
          accepting = accept();
          await expect.poll(waitingAtAll).toBe(1);
          resending = resend();
        } else {
          resending = resend();
          await expect.poll(waitingAtAll).toBe(1);
          accepting = accept();
        }
        await expect.poll(waitingAtAll).toBe(2);
        await row.release();
        return await Promise.all([accepting, resending]);
      });
      if (order === 'accept first') {
        expect(accepted).toBe(200);
        expect(resent).not.toBe('applied');
      } else {
        expect(resent).toBe('applied');
        expect(accepted).toBe(200);
      }
      const provisions = await w.db.admin.execute<{ id: string; login_id: string }>(
        'select id, login_id from login_provisions where invitation_id = $1',
        [invitationId],
      );
      expect(provisions).toHaveLength(1);
      const [p] = provisions;
      const raced: Accepted = {
        business: w.alpha,
        provision: p?.id ?? '',
        login: p?.login_id ?? '',
        subject: '',
        personId: '',
        address,
      };
      await made(raced);
      await made(raced, maker().provider, 0);
      expect(await linksOf(raced)).toBe(1);
    },
  );

  // Schedule 5: the ceiling, and an ask with no outcome.

  it('lets one of two links take the last place under the email ceiling', async () => {
    const worker = await drained();
    const first = await teamAccepted();
    await made(first);
    const second = await teamAccepted();
    await made(second);
    const links = [await linkOf(first), await linkOf(second)];
    // Every place but one held by asks with no outcome yet, on reset tokens made for the purpose.
    const fillers = Array.from({ length: 3 }, () => randomUUID());
    for (const id of fillers) {
      // oxlint-disable-next-line no-await-in-loop -- one filler at a time
      await w.db.admin.execute(
        `insert into password_reset_tokens (business_id, id, login_id, token_hash, expires_at)
         values ($1, $2, $3, $4, now() + interval '20 minutes')`,
        [w.alpha, id, first.login, sha256(id)],
      );
      // oxlint-disable-next-line no-await-in-loop -- one filler at a time
      await w.db.admin.execute(
        `insert into first_password_link_attempts (business_id, id, token_id, state)
         values ($1, gen_random_uuid(), $2, 'asked')`,
        [w.alpha, id],
      );
    }
    try {
      const limit = await holding(
        w.alpha,
        'select pg_advisory_xact_lock(hashtextextended($1, 0))',
        [`limit:${w.alpha}:email:email.send`],
      );
      // Mails held at custody until both asks are answered, so neither outcome frees a place.
      const answered = latch();
      const custody: Custody = {
        ...w.custody,
        dispatch: async (ref, request, onPiece, admit, handoff) => {
          await answered.opened;
          return await w.custody.dispatch(ref, request, onPiece, admit, handoff);
        },
      };
      const results = await onOwn(async (a, b) => {
        const sends = [a, b].map(
          async (db, index) =>
            await sendOwedPasswordLink(
              db,
              w.alpha,
              worker,
              links[index] ?? '',
              {
                ...w.broker,
                custody,
              },
              MAIL,
            ),
        );
        await expect.poll(waitingOnAdvisory).toBe(2);
        await limit.release();
        // One ask is refused at the ceiling with nothing asked; the other is held at custody.
        const refusedOne = await Promise.race(sends);
        answered.open();
        return [refusedOne, ...(await Promise.all(sends))];
      });
      expect(results[0]).toStrictEqual({ ok: false, code: 'EMAIL_AT_CEILING' });
      expect(results.slice(1).filter((r) => r.ok)).toHaveLength(1);
      expect([...(await tokensOf(first)), ...(await tokensOf(second))]).toHaveLength(1);
    } finally {
      await w.db.admin.execute(
        'delete from first_password_link_attempts where token_id = any($1::uuid[])',
        [fillers],
      );
      await w.db.admin.execute('delete from password_reset_tokens where id = any($1::uuid[])', [
        fillers,
      ]);
    }
  });

  it('never mails a link again while its first mail is asked with no outcome yet', async () => {
    const worker = await drained();
    const team = await teamAccepted();
    await made(team);
    const from = w.provider.received.length;
    const reached = latch();
    const answered = latch();
    const custody: Custody = {
      ...w.custody,
      dispatch: async (ref, request, onPiece, admit, handoff) => {
        reached.open();
        await answered.opened;
        return await w.custody.dispatch(ref, request, onPiece, admit, handoff);
      },
    };
    await onOwn(async (a, b) => {
      const first = passThrough(a, worker, custody);
      await reached.opened;
      expect(await attemptsOf(team)).toStrictEqual(['asked']);
      expect(await pass(worker, w.alpha, b)).toStrictEqual({ ok: true, emails: 0 });
      answered.open();
      expect(await first).toStrictEqual({ ok: true, emails: 1 });
    });
    expect(heardFor(team.address, from)).toHaveLength(1);
    expect(await tokensOf(team)).toHaveLength(1);
  });
});
