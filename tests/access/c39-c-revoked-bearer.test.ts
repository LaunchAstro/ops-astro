// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C39-C re-invite: a revoked client login stays refused at every door once its person holds another login, grants, an acting identity or a membership, while the provider's ending fails or is held, and raced against the card correction and the second accept
/* eslint-disable max-lines-per-function -- each schedule keeps its steps in one place */
//
// A revoked client login stays refused once its person is given another
// login. The ending is the login's own: login resolution reads it before the
// person's mapping, membership, grants or acting identity, so whatever the
// person is given later, and whatever the provider has or has not done about
// the old login's sessions, the old bearer is told its access ended at every
// door that names a refusal, and sign-in gives it its one concealing refusal
// and ends its half-made session. The new login stands on its own.

import { describe, expect, it } from 'vitest';
import {
  settleAccessEndings,
  type LoginProvider,
  type ProviderAnswer,
} from '../../packages/core-commands/src/index.ts';
import { connect } from '../../packages/core-records/src/index.ts';
import { grantTo } from '../commands/fixture.ts';
import {
  c,
  codeOf,
  grantsOf,
  inviteLogin,
  noDatabase,
  placed,
  readAs,
  send,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';
import { addressFor, linkIn } from './c39-t-world.ts';
import { latch, one } from './enrolment-accept-world.ts';
import {
  acceptedAt,
  cardAddress,
  contactsOf,
  correction,
  doorsFor,
  ENDED,
  revoked,
  STANDS,
} from './c39-c-reinvite-world.ts';
import { signIn, useApiDoors } from './c39-c-api-doors.ts';
import { act, enrolOn, holding, twoConnections, until, within } from './c39-c-race-world.ts';

useClientLoginWorld();
useApiDoors();

const failing = async (): Promise<ProviderAnswer<void>> =>
  await Promise.resolve({ ok: false, fault: 'unreachable' });

/** A provider whose every call fails: the endings stay owed. */
const DOWN: LoginProvider = {
  endSessions: failing,
  deactivate: failing,
  createUser: async () => await Promise.resolve({ ok: false, fault: 'unreachable' }),
};

const notShared = async (): Promise<boolean> => await Promise.resolve(false);

/** Whether the login's ending still owes the provider a step. */
const owedFor = async (personId: string, subject: string) =>
  await one<{ owed: boolean }>(
    `select bool_or(e.sessions_ended_at is null or e.login_deactivated_at is null) as owed
       from access_endings e join logins l on l.business_id = e.business_id and l.id = e.login_id
      where e.person_id = $1 and l.subject = $2`,
    [personId, subject],
  );

/** The person's logins and acting identities, as two generations leave them. */
const generationsOf = async (personId: string) =>
  await one(
    `select (select count(*)::int from person_logins where person_id = $1 and active) as mappings,
            (select count(*)::int from actors where person_id = $1 and kind = 'person') as actors,
            (select count(*)::int from actors
              where person_id = $1 and kind = 'person' and active) as live_actors,
            (select count(distinct e.login_id)::int from access_endings e
               join person_logins pl on pl.business_id = e.business_id and pl.login_id = e.login_id
              where pl.person_id = $1) as ended_logins,
            (select count(*)::int from memberships where person_id = $1) as memberships`,
    [personId],
  );

describe.skipIf(noDatabase)('a revoked client login, its person given another', () => {
  it('refuses the first bearer at every door while the provider fails, and the new login stands', async () => {
    const at = await placed();
    const first = await acceptedAt(at);
    expect(await doorsFor(first.login, at)).toStrictEqual(STANDS);
    expect(await revoked(at)).toBe('applied');
    await settleAccessEndings(w.db.app, at.business as never, DOWN, { sharedElsewhere: notShared });
    expect(await owedFor(at.personId, first.login.presented.subject)).toStrictEqual({ owed: true });

    expect(await cardAddress(at, addressFor('again'))).toBe('applied');
    const second = await acceptedAt(at);
    expect(second.login.personId).toBe(at.personId);
    expect(second.login.presented.subject).not.toBe(first.login.presented.subject);
    expect(second.login.actorId).not.toBe(first.login.actorId);
    expect(await generationsOf(at.personId)).toStrictEqual({
      mappings: 2,
      actors: 2,
      live_actors: 1,
      ended_logins: 1,
      memberships: 0,
    });
    expect(await grantsOf(at.personId)).toStrictEqual([
      `questionnaire:read@party:${at.clientId}`,
      `questionnaire:write@party:${at.clientId}`,
    ]);

    expect(await doorsFor(first.login, at)).toStrictEqual(ENDED);
    expect(await doorsFor(second.login, at)).toStrictEqual(STANDS);
    expect(await signIn(first.login)).toStrictEqual({
      answer: 'AUTH_UNKNOWN_LOGIN',
      key: undefined,
      ended: true,
    });
    expect(await signIn(second.login)).toStrictEqual({
      answer: 'business',
      key: expect.any(String),
      ended: false,
    });
    expect(await owedFor(at.personId, first.login.presented.subject)).toStrictEqual({ owed: true });
  });

  it('refuses the first bearer while a settle pass is held inside the provider’s call', async () => {
    const at = await placed();
    const first = await acceptedAt(at);
    expect(await revoked(at)).toBe('applied');
    expect(await cardAddress(at, addressFor('again'))).toBe('applied');
    const second = await acceptedAt(at);
    const [inCall, letGo] = [latch(), latch()];
    const slow: LoginProvider = {
      ...DOWN,
      endSessions: async () => {
        inCall.open();
        await letGo.opened;
        return { ok: true, value: undefined };
      },
    };
    // The settle pass on a connection of its own, which it keeps through the provider's call.
    const own = connect(w.db.appUrl);
    const settling = settleAccessEndings(own, at.business as never, slow, {
      sharedElsewhere: notShared,
    }).finally(async () => await own.close());
    await within(inCall.opened, 'the provider call');
    expect(await doorsFor(first.login, at)).toStrictEqual(ENDED);
    expect(await doorsFor(second.login, at)).toStrictEqual(STANDS);
    letGo.open();
    await within(settling, 'settle');
    expect(await doorsFor(first.login, at)).toStrictEqual(ENDED);
  });

  it('refuses a revoked login whatever grants, acting identity or membership its person holds later', async () => {
    const at = await placed();
    const first = await acceptedAt(at);
    expect(await revoked(at)).toBe('applied');
    // No product path gives an ended login's person these by hand; written here to prove that
    // the ending, not their absence, is what refuses the login.
    const [actor] = await w.db.admin.execute<{ id: string }>(
      `insert into actors (business_id, id, kind, person_id, active)
       values ($1, gen_random_uuid(), 'person', $2, true) returning id`,
      [at.business, at.personId],
    );
    await w.db.app.withBusiness(at.business, async (tx) => {
      const person = { ...c.admin, personId: at.personId };
      await grantTo(tx, person, 'read', { kind: 'party', id: at.clientId }, false, 'questionnaire');
      await grantTo(
        tx,
        person,
        'write',
        { kind: 'party', id: at.clientId },
        false,
        'questionnaire',
      );
    });
    expect(actor).toBeDefined();
    expect(await doorsFor(first.login, at)).toStrictEqual(ENDED);
    await w.db.admin.execute(
      `insert into memberships (business_id, id, person_id, role_key, active)
       values ($1, gen_random_uuid(), $2, 'member', true)`,
      [at.business, at.personId],
    );
    expect(await doorsFor(first.login, at)).toStrictEqual(ENDED);
  });

  it('revoke and a card correction raced: the correction waits for the revoke, then the person is invited and accepted again', async () => {
    const at = await placed();
    const first = await acceptedAt(at);
    expect(await contactsOf(at)).not.toContain(at.personId);
    const { command, ...body } = await correction(at, addressFor('raced'));
    await twoConnections(async (a, b) => {
      const row = await holding(
        at.business,
        'select id from clients where business_id = $1 and id = $2 for update',
        [at.business, at.clientId],
      );
      const revoking = act(a, at.business, c.admin, 'client_login.revoke', {
        clientId: at.clientId,
      });
      await until('row', 1, 'the revoke waits on the client row');
      const correcting = act(b, at.business, c.admin, command, body);
      await until('advisory', 1, 'the correction waits on the access lock');
      await row.release();
      expect(codeOf(await within(revoking, 'revoke'))).toBe('applied');
      expect(codeOf(await within(correcting, 'correction'))).toBe('applied');
    });
    const second = await acceptedAt(at);
    expect(await doorsFor(first.login, at)).toStrictEqual(ENDED);
    expect(await doorsFor(second.login, at)).toStrictEqual(STANDS);
  });

  it('the first bearer is refused while the second accept is held before its commit, and after it', async () => {
    const at = await placed();
    const first = await acceptedAt(at);
    expect(await revoked(at)).toBe('applied');
    expect(await cardAddress(at, addressFor('held'))).toBe('applied');
    const made = await inviteLogin(c.admin, at);
    const invitationId = String((made as { recordId?: unknown }).recordId);
    expect(await send(invitationId, at.business)).toMatchObject({ ok: true });
    const { token } = linkIn(w.provider.outbox.at(-1)?.body);
    await twoConnections(async (a) => {
      // The business's audit chain, which the accept takes after its seat is written.
      const chain = await holding(
        at.business,
        'select pg_advisory_xact_lock(hashtextextended($1::text, 0))',
        [at.business.toLowerCase()],
      );
      const accepting = enrolOn(a, token);
      await until('advisory', 1, 'the accept waits on the audit chain with its seat written');
      expect(
        codeOf(
          await readAs(first.login, at.business, 'questionnaire.get', { clientId: at.clientId }),
        ),
      ).toBe('AUTH_ACCESS_ENDED');
      await chain.release();
      expect(await within(accepting, 'accept')).toBe(200);
    });
    expect(await doorsFor(first.login, at)).toStrictEqual(ENDED);
  });
});
