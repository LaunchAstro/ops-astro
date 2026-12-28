// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C39-C re-invite raced: a card edit or unlink against the same person's second accept in both orders, the second login's revoke against its accept in both orders, and the first login's late or lost provisioning answer after the second login was made, each on separate connections with the wait observed
/* eslint-disable max-lines, max-lines-per-function -- each schedule keeps its interleaving in one place, on its own connections */
//
// The same person's second client login raced, each interleaving forced on
// connections of its own: a lock is held from another connection, the leader
// is seen waiting on it, the follower is seen waiting behind the leader, and
// only then is the lock let go. A card edit or an unlink against the second
// accept, in both orders; the second login's revoke against its accept, in
// both orders; and the first login's provisioning answering late, or lost,
// after the second login was made. After each: the rows as well as the
// answers, every act inside its bound.

import { describe, expect, it } from 'vitest';
import {
  settleLoginProvisions,
  type LoginProvider,
  type ProviderAnswer,
} from '../../packages/core-commands/src/index.ts';
import {
  c,
  codeOf,
  grantsOf,
  inviteLogin,
  noDatabase,
  placed,
  send,
  useClientLoginWorld,
  w,
  type Placed,
} from './c39-c-world.ts';
import { addressFor, linkIn } from './c39-t-world.ts';
import { latch, one, seated } from './enrolment-accept-world.ts';
import { useApiDoors } from './c39-c-api-doors.ts';
import {
  acceptedAt,
  cardAddress,
  correction,
  doorsFor,
  ENDED,
  revoked,
  STANDS,
  teamReaches,
} from './c39-c-reinvite-world.ts';
import { act, enrolOn, holding, twoConnections, until, within } from './c39-c-race-world.ts';

useClientLoginWorld();
useApiDoors();

/** The business's audit chain, which an accept takes once its seat is written. */
const CHAIN = 'select pg_advisory_xact_lock(hashtextextended($1::text, 0))';

/** The first login accepted and revoked, the card moved, the second invited and sent. */
async function replacing(at: Placed) {
  const first = await acceptedAt(at);
  // Before the first login ends, the person is no contact an invite reaches.
  expect(codeOf(await inviteLogin(c.admin, at))).toBe('NOT_FOUND');
  expect(await revoked(at)).toBe('applied');
  const address = addressFor('second');
  expect(await cardAddress(at, address)).toBe('applied');
  const made = await inviteLogin(c.admin, at);
  expect(codeOf(made)).toBe('applied');
  const invitationId = String((made as { recordId?: unknown }).recordId);
  expect(await send(invitationId, at.business)).toMatchObject({ ok: true });
  return { first, invitationId, address, token: linkIn(w.provider.outbox.at(-1)?.body).token };
}

/** The address on the person, as the accept confirms it and a card edit may retire it. */
const addressRow = async (personId: string, address: string) =>
  await one(
    `select review_state, retired_at is null as live from person_identifiers
      where person_id = $1 and kind = 'email' and value = $2`,
    [personId, address],
  );

/** The endings each of the person's logins has, in the order the logins were made. */
const endingsPerLogin = async (personId: string): Promise<readonly number[]> =>
  (
    await w.db.admin.execute<{ n: number }>(
      `select (select count(*)::int from access_endings e
                where e.business_id = pl.business_id and e.login_id = pl.login_id) as n
         from person_logins pl join logins l on l.business_id = pl.business_id and l.id = pl.login_id
        where pl.person_id = $1
        order by l.created_at, l.id`,
      [personId],
    )
  ).map((row) => row.n);

/** The contact write a schedule races: the card's address moved, or the link ended. */
async function contactWrite(
  at: Placed,
  kind: 'edit' | 'unlink',
): Promise<{ readonly command: string } & Readonly<Record<string, unknown>>> {
  if (kind === 'edit') return await correction(at, addressFor('late'));
  await teamReaches(at);
  return { command: 'record.unlink', recordId: at.clientId, contactRecordId: at.personId };
}

const unused = async (): Promise<ProviderAnswer<void>> =>
  await Promise.resolve({ ok: false, fault: 'unreachable' });

/** A provider whose make answers `made` once released, and the subjects it was asked for. */
function slowMaker() {
  const asked: string[] = [];
  const gate = latch();
  const provider: LoginProvider = {
    endSessions: unused,
    deactivate: unused,
    createUser: async (subject) => {
      asked.push(subject);
      await gate.opened;
      return { ok: true, value: 'made' };
    },
  };
  return { asked, provider, release: gate.open };
}

/** A login's provision and whether its ending owes the provider a step. */
const provisionOf = async (invitationId: string) =>
  await one<{ id: string; login_id: string; state: string; tries: number; owed: boolean | null }>(
    `select p.id, p.login_id, p.state, p.tries,
            (select bool_or(e.sessions_ended_at is null or e.login_deactivated_at is null)
               from access_endings e
              where e.business_id = p.business_id and e.login_id = p.login_id) as owed
       from login_provisions p where p.invitation_id = $1`,
    [invitationId],
  );

/** The ending's steps stamped done, as a ban answered "no such user" leaves them. */
const settledAsGone = async (loginId: string): Promise<void> => {
  await w.db.admin.execute(
    `update access_endings set sessions_ended_at = now(), login_deactivated_at = now()
      where login_id = $1`,
    [loginId],
  );
};

describe.skipIf(noDatabase)("the same person's second client login, raced", () => {
  for (const kind of ['edit', 'unlink'] as const) {
    it(`a ${kind} waiting on the second accept is refused once the accept commits, and the new address stays confirmed`, async () => {
      const at = await placed();
      const second = await replacing(at);
      const { command, ...body } = await contactWrite(at, kind);
      await twoConnections(async (a, b) => {
        const chain = await holding(at.business, CHAIN, [at.business.toLowerCase()]);
        const accepting = enrolOn(a, second.token);
        await until('advisory', 1, 'the accept waits on the audit chain, its seat written');
        const writing = act(b, at.business, c.admin, command, body);
        await until('row', 1, `the ${kind} waits on the client row the accept holds`);
        await chain.release();
        expect(await within(accepting, 'accept')).toBe(200);
        expect(codeOf(await within(writing, kind))).toBe('CONTACT_NOT_OF_THIS_CLIENT');
      });
      expect(await addressRow(at.personId, second.address)).toStrictEqual({
        review_state: 'confirmed',
        live: true,
      });
      expect(await seated(second.invitationId)).toMatchObject({ spent: 1, actors: 1, logins: 2 });
    });

    it(`a ${kind} that holds the client first leaves the second accept refused, its token unspent and nothing seated`, async () => {
      const at = await placed();
      const second = await replacing(at);
      const { command, ...body } = await contactWrite(at, kind);
      await twoConnections(async (a, b) => {
        const chain = await holding(at.business, CHAIN, [at.business.toLowerCase()]);
        const writing = act(b, at.business, c.admin, command, body);
        await until('advisory', 1, `the ${kind} waits on the audit chain, its locks held`);
        const accepting = enrolOn(a, second.token);
        await until('row', 1, `the accept waits on the client row the ${kind} holds`);
        await chain.release();
        expect(codeOf(await within(writing, kind))).toBe('applied');
        expect(await within(accepting, 'accept')).toBe(401);
      });
      expect(await seated(second.invitationId)).toMatchObject({
        state: 'pending',
        spent: 0,
        actors: 0,
        memberships: 0,
        logins: 1,
        owed: 0,
      });
      expect(await grantsOf(at.personId)).toStrictEqual([]);
    });
  }

  it('the second accept first, then its revoke: the second login ends, one ending each, no live grant', async () => {
    const at = await placed();
    const second = await replacing(at);
    await twoConnections(async (a, b) => {
      const row = await holding(
        at.business,
        'select id from clients where business_id = $1 and id = $2 for update',
        [at.business, at.clientId],
      );
      const accepting = enrolOn(a, second.token);
      await until('row', 1, 'the accept waits on the client row');
      const revoking = act(b, at.business, c.admin, 'client_login.revoke', {
        clientId: at.clientId,
      });
      await until('advisory', 1, 'the revoke waits on the access lock the accept holds');
      await row.release();
      expect(await within(accepting, 'accept')).toBe(200);
      expect(codeOf(await within(revoking, 'revoke'))).toBe('applied');
    });
    expect(await endingsPerLogin(at.personId)).toStrictEqual([1, 1]);
    expect(await grantsOf(at.personId)).toStrictEqual([]);
  });

  it('the revoke first, then the second accept: the link is dead and nothing is seated', async () => {
    const at = await placed();
    const second = await replacing(at);
    await twoConnections(async (a, b) => {
      const row = await holding(
        at.business,
        'select id from clients where business_id = $1 and id = $2 for update',
        [at.business, at.clientId],
      );
      const revoking = act(b, at.business, c.admin, 'client_login.revoke', {
        clientId: at.clientId,
      });
      await until('row', 1, 'the revoke waits on the client row');
      const accepting = enrolOn(a, second.token);
      await until('advisory', 1, 'the accept waits on the access lock the revoke holds');
      await row.release();
      expect(codeOf(await within(revoking, 'revoke'))).toBe('applied');
      expect(await within(accepting, 'accept')).toBe(401);
    });
    expect(await endingsPerLogin(at.personId)).toStrictEqual([1]);
    expect(await grantsOf(at.personId)).toStrictEqual([]);
    expect(await doorsFor(second.first.login, at)).toStrictEqual(ENDED);
  });

  it("the first login's make answering after the second login was made owes only the first login's ending again", async () => {
    const at = await placed();
    const first = await acceptedAt(at);
    const before = await provisionOf(first.invitationId);
    const { asked, provider, release } = slowMaker();
    const settling = settleLoginProvisions(w.db.app, at.business as never, provider, {
      only: [before.id],
    });
    await expect.poll(() => asked.length).toBe(1);
    expect(await revoked(at)).toBe('applied');
    await settledAsGone(before.login_id);
    expect(await cardAddress(at, addressFor('second'))).toBe('applied');
    const second = await acceptedAt(at);
    release();
    await settling;
    expect(await provisionOf(first.invitationId)).toMatchObject({ state: 'done', owed: true });
    expect(await provisionOf(second.invitationId)).toMatchObject({
      state: 'owed',
      tries: 0,
      owed: null,
    });
    expect(asked).toStrictEqual([first.login.presented.subject]);
    expect(await doorsFor(first.login, at)).toStrictEqual(ENDED);
    expect(await doorsFor(second.login, at)).toStrictEqual(STANDS);
  });

  it("the first login's lost answer is cancelled after the second login was made, and the second is still made", async () => {
    const at = await placed();
    const first = await acceptedAt(at);
    const before = await provisionOf(first.invitationId);
    const lost: LoginProvider = {
      endSessions: unused,
      deactivate: unused,
      createUser: async () => await Promise.resolve({ ok: false, fault: 'slow' }),
    };
    await settleLoginProvisions(w.db.app, at.business as never, lost, { only: [before.id] });
    expect(await revoked(at)).toBe('applied');
    await settledAsGone(before.login_id);
    expect(await cardAddress(at, addressFor('second'))).toBe('applied');
    const second = await acceptedAt(at);
    const owedSecond = await provisionOf(second.invitationId);
    const late = slowMaker();
    await settleLoginProvisions(w.db.app, at.business as never, late.provider, {
      only: [before.id],
      claimSeconds: 0,
    });
    expect(late.asked).toStrictEqual([]);
    expect(await provisionOf(first.invitationId)).toMatchObject({ state: 'cancelled', owed: true });
    expect(await provisionOf(second.invitationId)).toStrictEqual(owedSecond);
    const maker = slowMaker();
    maker.release();
    await settleLoginProvisions(w.db.app, at.business as never, maker.provider, {
      only: [owedSecond.id],
    });
    expect(maker.asked).toStrictEqual([second.login.presented.subject]);
    expect(await provisionOf(second.invitationId)).toMatchObject({ state: 'done', owed: null });
    expect(await doorsFor(second.login, at)).toStrictEqual(STANDS);
  });
});
