// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: First-password link under concurrency: two settles, two passes, an ending at each point of the mail, a spend against an ending, a second live token, a resend against an accept
/* eslint-disable max-lines-per-function, max-lines -- each schedule keeps its steps in one place */
//
// The first-password link under concurrency, each schedule on connections of
// its own. Two settles of one provision that both hear `made` owe one link.
// Two mail passes held on one owed link mint one token and send one mail. An
// ending committed while the pass waits on the link, or before the mail's
// admission at custody, sends nothing; one started while the admission is
// held waits until custody has the request, and its link is then refused. A
// spend and an ending are ordered by the access lock: an ending that holds it
// first refuses the spend, with nothing spent and the provider never asked;
// a spend that holds it first sets the password before the ending commits.
// The database refuses a second live token for one link, and a resend racing
// the accept still makes one login, owed one link.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { LoginProvider } from '../../packages/core-commands/src/index.ts';
import {
  deliverOwedPasswordLinks,
  type Admit,
  type Custody,
} from '../../packages/core-custody/src/index.ts';
import { connect } from '../../packages/core-records/src/index.ts';
import { linkIn } from './c39-t-world.ts';
import {
  addressFor,
  as,
  c,
  codeOf,
  enrol,
  noDatabase,
  send,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';
import { latch, one } from './enrolment-accept-world.ts';
import {
  attemptsOf,
  heardFor,
  linksOf,
  made,
  maker,
  pass,
  mailedLinkIn,
  teamAccepted,
  timing,
  tokensOf,
  workerOf,
  type Accepted,
} from './first-password-world.ts';
import { askedFor, onDispatch, setWith, usePasswordRoute } from './first-password-route.ts';

useClientLoginWorld();
usePasswordRoute();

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

/** The business's audit chain held, as its trigger takes it. */
const holdingChain = async (business: string) =>
  await holding(business, 'select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [
    business,
  ]);

/** Whether another backend waits on a lock while running a statement that names `text`. */
const waitingOn = async (text: string): Promise<boolean> =>
  (
    await one<{ waiting: boolean }>(
      `select exists (select 1 from pg_stat_activity
                       where wait_event_type = 'Lock' and query like $1) as waiting`,
      [`%${text}%`],
    )
  ).waiting;

/** Whether someone waits on an advisory lock: the access lock, the chain, a limit. */
const waitingOnAdvisory = async (): Promise<number> =>
  (
    await one<{ n: number }>(
      `select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted`,
      [],
    )
  ).n;

/** A worker, after a pass of its own has mailed every link earlier cases left owed. */
async function drained(): Promise<string> {
  const worker = await workerOf();
  expect(await pass(worker)).toMatchObject({ ok: true });
  return worker;
}

/** A made teammate's mailed link: its token. */
async function mailedTeammate(worker: string): Promise<{ team: Accepted; token: string }> {
  const team = await teamAccepted();
  await made(team);
  const from = w.provider.received.length;
  expect(await pass(worker)).toStrictEqual({ ok: true, emails: 1 });
  return { team, token: mailedLinkIn(heardFor(team.address, from)[0]).token };
}

const ended = async (team: Accepted): Promise<string> =>
  codeOf(await as(c.admin, 'access.end', { holderId: team.personId }));

describe.skipIf(noDatabase)('the first-password link under concurrency', () => {
  it('owes one link when two settles of one provision both hear the provider made it', async () => {
    const team = await teamAccepted();
    const both = latch();
    let asked = 0;
    const slow: LoginProvider = {
      ...maker().provider,
      createUser: async () => {
        asked += 1;
        if (asked === 2) both.open();
        await both.opened;
        return { ok: true, value: 'made' };
      },
    };
    const first = made(team, slow);
    await expect.poll(() => asked).toBe(1);
    // The second settle claims the same row once the first's claim has lapsed.
    await made(team, slow, 0);
    await first;
    expect(asked).toBe(2);
    expect(await linksOf(team)).toBe(1);
  });

  it('mints one token and sends one mail when two passes wait on one owed link', async () => {
    const worker = await drained();
    const team = await teamAccepted();
    await made(team);
    const from = w.provider.received.length;
    const link = await holdingLink(team);
    const unitA = connect(w.db.appUrl);
    const unitB = connect(w.db.appUrl);
    try {
      const passes = Promise.all([pass(worker, w.alpha, unitA), pass(worker, w.alpha, unitB)]);
      await expect.poll(async () => await waitingOn('first_password_links')).toBe(true);
      await link.release();
      const emails = (await passes).map((done) => (done.ok ? done.emails : -1));
      expect(emails.toSorted()).toStrictEqual([0, 1]);
    } finally {
      await Promise.all([unitA.close(), unitB.close()]);
    }
    expect(heardFor(team.address, from)).toHaveLength(1);
    expect(await tokensOf(team)).toHaveLength(1);
    expect(await attemptsOf(team)).toStrictEqual(['asked', 'accepted']);
  });

  it('mints nothing when the login is ended while the pass waits on its link', async () => {
    const worker = await drained();
    const team = await teamAccepted();
    await made(team);
    const link = await holdingLink(team);
    const unit = connect(w.db.appUrl);
    try {
      const passing = pass(worker, w.alpha, unit);
      await expect.poll(async () => await waitingOn('first_password_links')).toBe(true);
      expect(await ended(team)).toBe('applied');
      await link.release();
      expect(await passing).toStrictEqual({ ok: true, emails: 0 });
    } finally {
      await unit.close();
    }
    expect(await tokensOf(team)).toStrictEqual([]);
  });

  it('sends nothing when the login is ended after the ask and before custody admits the mail', async () => {
    const worker = await drained();
    const team = await teamAccepted();
    await made(team);
    const from = w.provider.received.length;
    const custody: Custody = {
      ...w.custody,
      dispatch: async (ref, request, onPiece, admit, handoff) => {
        expect(await ended(team)).toBe('applied');
        return await w.custody.dispatch(ref, request, onPiece, admit, handoff);
      },
    };
    const passed = await deliverOwedPasswordLinks(w.db.app, w.alpha, worker, {
      ...timing(),
      broker: { ...w.broker, custody },
    });
    expect(passed).toMatchObject({ ok: true });
    expect(heardFor(team.address, from)).toStrictEqual([]);
    expect(await attemptsOf(team)).toStrictEqual(['asked', 'failed']);
    expect(await tokensOf(team)).toMatchObject([{ spent: false }]);
  });

  it('holds an ending until custody has the admitted mail, and then refuses its link', async () => {
    const worker = await drained();
    const team = await teamAccepted();
    await made(team);
    const from = w.provider.received.length;
    let ending: Promise<string> = Promise.resolve('');
    const custody: Custody = {
      ...w.custody,
      dispatch: async (ref, request, onPiece, admit, handoff) => {
        const held: Admit | undefined =
          admit === undefined
            ? undefined
            : async () => {
                const admission = await admit();
                const before = await waitingOnAdvisory();
                ending = ended(team);
                await expect.poll(waitingOnAdvisory).toBeGreaterThan(before);
                return admission;
              };
        return await w.custody.dispatch(ref, request, onPiece, held, handoff);
      },
    };
    // The mail unit on its own connection, so the ending waits on the lock alone.
    const unit = connect(w.db.appUrl);
    try {
      expect(
        await deliverOwedPasswordLinks(unit, w.alpha, worker, {
          ...timing(),
          broker: { ...w.broker, custody },
        }),
      ).toStrictEqual({ ok: true, emails: 1 });
    } finally {
      await unit.close();
    }
    expect(await ending).toBe('applied');
    const { token } = mailedLinkIn(heardFor(team.address, from)[0]);
    expect(await setWith(token)).toStrictEqual({
      status: 401,
      body: { code: 'RESET_LINK_INVALID' },
    });
    expect(askedFor(team.subject)).toStrictEqual([]);
  });

  it('refuses a spend that waited on the access lock behind an ending, spending nothing and asking nothing', async () => {
    const worker = await drained();
    const { team, token } = await mailedTeammate(worker);
    const chain = await holdingChain(w.alpha);
    const ending = ended(team);
    await expect.poll(waitingOnAdvisory).toBeGreaterThan(0);
    const spending = setWith(token);
    await expect.poll(waitingOnAdvisory).toBeGreaterThan(1);
    await chain.release();
    expect(await ending).toBe('applied');
    expect(await spending).toStrictEqual({ status: 401, body: { code: 'RESET_LINK_INVALID' } });
    expect(askedFor(team.subject)).toStrictEqual([]);
    expect(await tokensOf(team)).toMatchObject([{ spent: false }]);
  });

  it('refuses a spend whose ending queued behind it: the ending commits before custody, which asks nothing', async () => {
    const worker = await drained();
    const { team, token } = await mailedTeammate(worker);
    const row = await holding(
      w.alpha,
      `select id from password_reset_tokens where login_id = $1 and link_id is not null
          for update`,
      [team.login],
    );
    const spending = setWith(token);
    await expect.poll(async () => await waitingOn('password_reset_tokens')).toBe(true);
    const ending = ended(team);
    await expect.poll(waitingOnAdvisory).toBeGreaterThan(0);
    await row.release();
    // The spend commits first; the ending, queued on the access lock, takes it before custody's
    // admission does, so the password is never set for the ended login.
    expect(await spending).toStrictEqual({ status: 401, body: { code: 'RESET_LINK_INVALID' } });
    expect(await ending).toBe('applied');
    expect(askedFor(team.subject)).toStrictEqual([]);
  });

  it('asks the provider nothing when an ending commits after the spend and before custody sends', async () => {
    const worker = await drained();
    const { team, token } = await mailedTeammate(worker);
    onDispatch(async (admit) => {
      expect(await ended(team)).toBe('applied');
      return admit;
    });
    try {
      expect((await setWith(token)).status).not.toBe(200);
    } finally {
      onDispatch();
    }
    expect(askedFor(team.subject)).toStrictEqual([]);
  });

  it('holds an ending that starts while custody is admitting the password until custody has it', async () => {
    const worker = await drained();
    const { team, token } = await mailedTeammate(worker);
    let ending: Promise<string> = Promise.resolve('');
    onDispatch(
      async (admit) =>
        await Promise.resolve(
          admit === undefined
            ? undefined
            : async () => {
                const admission = await admit();
                const before = await waitingOnAdvisory();
                ending = ended(team);
                // The ending waits on the admission's access lock while the password is not yet sent.
                await expect.poll(waitingOnAdvisory).toBeGreaterThan(before);
                expect(askedFor(team.subject)).toStrictEqual([]);
                return admission;
              },
        ),
    );
    try {
      expect(await setWith(token)).toStrictEqual({ status: 200, body: { passwordSet: true } });
    } finally {
      onDispatch();
    }
    expect(await ending).toBe('applied');
    expect(askedFor(team.subject)).toHaveLength(1);
  });

  it('refuses a second live token for one link in the database', async () => {
    const worker = await drained();
    const { team } = await mailedTeammate(worker);
    await expect(
      w.db.admin.execute(
        `insert into password_reset_tokens
           (business_id, id, login_id, token_hash, expires_at, link_id)
         select business_id, $2, login_id, repeat('a', 64), now() + interval '1 hour', link_id
           from password_reset_tokens where login_id = $1 and link_id is not null`,
        [team.login, randomUUID()],
      ),
    ).rejects.toThrow(/password_reset_tokens_one_live_link/u);
    expect(await pass(worker)).toStrictEqual({ ok: true, emails: 0 });
  });

  it('makes one login owed one link when a resend races the accept', async () => {
    const address = addressFor('resend-accept');
    const created = await as(c.admin, 'invitation.create', {
      name: 'Rae Racer',
      email: address,
      role: 'member',
    });
    const invitationId = String((created as { recordId?: unknown }).recordId);
    expect(await send(invitationId)).toMatchObject({ ok: true });
    const { token } = linkIn(w.provider.outbox.at(-1)?.body);
    const [accepted] = await Promise.all([
      enrol(token),
      as(c.admin, 'invitation.resend', { invitationId }),
    ]);
    expect(accepted.status).toBe(200);
    const provisions = await w.db.admin.execute<{ id: string; login_id: string }>(
      'select id, login_id from login_provisions where invitation_id = $1',
      [invitationId],
    );
    expect(provisions).toHaveLength(1);
    const [row] = provisions;
    const raced: Accepted = {
      business: w.alpha,
      provision: row?.id ?? '',
      login: row?.login_id ?? '',
      subject: '',
      personId: '',
      address,
    };
    await made(raced);
    await made(raced, maker().provider, 0);
    expect(await linksOf(raced)).toBe(1);
  });
});
