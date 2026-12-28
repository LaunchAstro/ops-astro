// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C39-C schedules: an invite past the old invitation's lifetime takes the slot, an invite locks its contact before the audit chain, a revoke whose key lapses on the chain is refused at commit, an archive during acceptance seats nothing, and a client login's history names no teammate
/* eslint-disable max-lines, max-lines-per-function -- each schedule keeps its interleaving in one place */
//
// A client's login under forced schedules, each on connections of its own:
// an invite that waits past the old invitation's lifetime still takes the
// client's slot; an invite takes its contact's lock before the audit chain,
// so a teammate editing that contact never deadlocks with it; a revoke whose
// caller's key lapses while it waits on the audit chain is refused at
// commit; an archive committed while an acceptance waits leaves nothing
// seated; and one person invited at two clients is seated once. And what a
// client login reads of its own answers' history names no teammate. Every
// name and address is made up.

import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import { enrol as enrolMember, grantTo } from '../commands/fixture.ts';
import {
  addressFor,
  as,
  asLogin,
  c,
  codeOf,
  enrol,
  grantsOf,
  inviteLogin,
  invitedLogin,
  newClient,
  newContact,
  noDatabase,
  placed,
  readAs,
  shareAt,
  signedIn,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';
import {
  act,
  clientRow,
  enrolOn,
  holding,
  liveAt,
  twoConnections,
  type Held,
  until,
  within,
} from './c39-c-race-world.ts';
import { one } from './enrolment-accept-world.ts';
import { connect, type Database } from '../../packages/core-records/src/index.ts';

useClientLoginWorld();

const LINE = 'q_9b3091711feb';

/** The audit chain's key for a business, as its trigger takes it. */
const CHAIN = 'select pg_advisory_xact_lock(hashtextextended($1::text, 0))';

/** Whether anyone holds the business's audit chain now (a try that is let go at once). */
async function chainFree(business: string): Promise<boolean> {
  const [row] = await w.db.admin.execute<{ got: boolean }>(
    'select pg_try_advisory_xact_lock(hashtextextended($1::text, 0)) as got',
    [business],
  );
  return row?.got === true;
}

/** A person's display name. */
const nameOf = async (personId: string): Promise<string> =>
  (await one<{ n: string }>('select display_name as n from people where id = $1', [personId])).n;

/** Locks held by the case running now; each is let go once, and all of them if the case fails. */
const open = new Set<Held>();

function tracked(held: Held): Held {
  let done = false;
  const once: Held = {
    release: async () => {
      if (done) return;
      done = true;
      open.delete(once);
      await held.release();
    },
  };
  open.add(once);
  return once;
}

/** Two connections for the case, its held locks let go before they close, whatever happened. */
async function racing(work: (a: Database) => Promise<void>): Promise<void> {
  await twoConnections(async (a) => {
    try {
      await work(a);
    } finally {
      for (const held of open) {
        // eslint-disable-next-line no-await-in-loop -- one lock after another
        await held.release().catch(() => null);
      }
    }
  });
}

/** The questionnaire's read and write at the client for the administrator, as a teammate holds them. */
async function answersFor(clientId: string): Promise<void> {
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    for (const action of ['read', 'write'] as const) {
      // eslint-disable-next-line no-await-in-loop -- two grants in turn
      await grantTo(tx, c.admin, action, { kind: 'party', id: clientId }, false, 'questionnaire');
    }
  });
}

/** The contact's card corrected to `address`, as a teammate with the record key edits it. */
async function correctCard(clientId: string, personId: string, address: string): Promise<void> {
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, c.admin, 'write', { kind: 'party', id: clientId }, false, 'record');
  });
  const { revision } = await one<{ revision: number }>(
    'select revision from records where id = $1',
    [personId],
  );
  const edited = await as(c.admin, 'record.update', {
    recordId: personId,
    clientRecordId: clientId,
    expectedRevision: Number(revision),
    fields: { email: address },
  });
  expect(codeOf(edited)).toBe('applied');
}

const answer = (main: string) => ({
  version: VOICE_V5.version,
  questionCode: LINE,
  value: { main, followup: '', note: '' },
});

describe.skipIf(noDatabase)("a client's login under forced schedules", () => {
  it("an invite that waits past the old invitation's lifetime takes the client's slot", async () => {
    const at = await placed();
    expect(codeOf(await inviteLogin(c.admin, at))).toBe('applied');
    const second = await newContact(w.alpha, at.clientId);
    await w.db.admin.execute(
      `update invitations set expires_at = clock_timestamp() + interval '1500 milliseconds'
        where client_id = $1 and state = 'pending'`,
      [at.clientId],
    );
    await racing(async (a) => {
      const row = tracked(await clientRow(at));
      const inviting = act(a, w.alpha, c.admin, 'client_login.invite', {
        clientId: at.clientId,
        contactRecordId: second,
      });
      await until('row', 1, "the invite waits on the client's row");
      await delay(2000);
      await row.release();
      expect(codeOf(await within(inviting, 'invite'))).toBe('applied');
    });
    expect(
      await one(
        `select count(*) filter (where state = 'expired')::int as expired,
                count(*) filter (where state = 'pending')::int as pending
           from invitations where client_id = $1`,
        [at.clientId],
      ),
    ).toStrictEqual({ expired: 1, pending: 1 });
  });

  it("an invite waits for its contact before the audit chain, so a teammate's edit of that contact never deadlocks with it", async () => {
    const at = await placed();
    expect(codeOf(await inviteLogin(c.admin, at))).toBe('applied');
    await w.db.admin.execute(
      `update invitations set expires_at = now() - interval '1 minute'
        where client_id = $1 and state = 'pending'`,
      [at.clientId],
    );
    const person = await newContact(w.alpha, at.clientId);
    await racing(async (a) => {
      // The teammate's edit holds the contact, as the contact writer does, before its own audit.
      const editing = tracked(
        await holding(
          w.alpha,
          'select id from people where business_id = $1 and id = $2 for update',
          [w.alpha, person],
        ),
      );
      const inviting = act(a, w.alpha, c.admin, 'client_login.invite', {
        clientId: at.clientId,
        contactRecordId: person,
      });
      await until('row', 1, 'the invite waits on the contact');
      expect(await chainFree(w.alpha), 'the waiting invite holds no audit chain').toBe(true);
      await editing.release();
      expect(codeOf(await within(inviting, 'invite'))).toBe('applied');
    });
  });

  it("a revoke whose caller's key lapses while it waits on the audit chain is refused at commit, and the login stands", async () => {
    const at = await placed();
    const { token } = await invitedLogin(at);
    expect((await enrol(token)).status).toBe(200);
    const sharer = await enrolMember(w.db.app, w.alpha, 'Rae Client Lead');
    await shareAt(sharer, at.clientId);
    await racing(async (a) => {
      const chain = tracked(await holding(w.alpha, CHAIN, [w.alpha]));
      const revoking = act(a, w.alpha, sharer, 'client_login.revoke', { clientId: at.clientId });
      await until('advisory', 1, 'the revoke waits on the audit chain');
      await w.db.admin.execute(
        `update grants set expires_at = now() where subject_id = $1 and collection = 'access'`,
        [sharer.personId],
      );
      await chain.release();
      expect(codeOf(await within(revoking, 'revoke'))).toBe('SCOPE_NOT_GRANTED');
    });
    expect(await grantsOf(at.personId)).toHaveLength(2);
    expect(await liveAt(at.clientId)).toStrictEqual({ live: 1, logins: 1 });
  });

  it('an archive committed while an acceptance waits on the client leaves nothing seated', async () => {
    const at = await placed();
    const { token } = await invitedLogin(at);
    await racing(async (a) => {
      const archiving = tracked(
        await holding(
          w.alpha,
          `update clients set archived_at = now(), archived_by_actor_id = $3
          where business_id = $1 and id = $2`,
          [w.alpha, at.clientId, c.admin.actorId],
        ),
      );
      const accepting = enrolOn(a, token);
      await until('row', 1, 'the acceptance waits on the client');
      await archiving.release();
      expect(await within(accepting, 'accept')).not.toBe(200);
    });
    expect(await grantsOf(at.personId)).toStrictEqual([]);
    expect(await liveAt(at.clientId)).toMatchObject({ logins: 0 });
  });

  it("names no teammate in the history of the client's own answers, and names the client's own changes", async () => {
    const at = await placed();
    const { invitationId, token } = await invitedLogin(at);
    expect((await enrol(token)).status).toBe(200);
    const login = await signedIn(invitationId, at.business);
    await answersFor(at.clientId);
    const body = { clientId: at.clientId };
    expect(
      codeOf(
        await asLogin(c.admin, w.alpha, 'questionnaire.answer', {
          ...body,
          ...answer('Made-up one'),
        }),
      ),
    ).toBe('applied');
    expect(
      codeOf(
        await asLogin(login, w.alpha, 'questionnaire.answer', {
          ...body,
          ...answer('Made-up two'),
        }),
      ),
    ).toBe('applied');
    expect(
      codeOf(
        await asLogin(c.admin, w.alpha, 'questionnaire.answer', {
          ...body,
          ...answer('Made-up three'),
        }),
      ),
    ).toBe('applied');
    const teammate = await nameOf(c.admin.personId);
    const own = await nameOf(at.personId);

    const theirs = await readAs(login, w.alpha, 'questionnaire.get', { ...body, history: true });
    const changes = (
      theirs as unknown as {
        questionnaire: { history: Record<string, { by: string | null; byKind: string }[]> };
      }
    ).questionnaire.history[LINE];
    expect(JSON.stringify(theirs)).not.toContain(teammate);
    expect(changes?.map((change) => change.by)).toContain(own);
    expect(changes?.some((change) => change.by === null && change.byKind === 'person')).toBe(true);

    // The team's view is unchanged: the teammate is named there.
    const team = await readAs(c.admin, w.alpha, 'questionnaire.get', { ...body, history: true });
    expect(JSON.stringify(team)).toContain(teammate);
  });
  it('one person invited at two clients: two acceptances at once seat one login, and the other is refused, never a fault', async () => {
    const at = await placed();
    const here = await invitedLogin(at);
    const moved = addressFor('moved');
    await correctCard(at.clientId, at.personId, moved);
    const second = await newClient(w.alpha);
    await w.db.admin.execute(
      `insert into record_links (business_id, id, link_type, from_record_id, to_record_id, is_main)
       values ($1, gen_random_uuid(), 'contact', $2, $3, false)`,
      [w.alpha, second, at.personId],
    );
    const there = await invitedLogin({ ...at, clientId: second, address: moved });
    await racing(async (a) => {
      const b = connect(w.db.appUrl);
      try {
        const person = tracked(
          await holding(
            w.alpha,
            'select id from people where business_id = $1 and id = $2 for update',
            [w.alpha, at.personId],
          ),
        );
        const accepts = [enrolOn(a, here.token), enrolOn(b, there.token)];
        await until('row', 1, 'an acceptance waits on the person');
        await person.release();
        const statuses = await within(Promise.all(accepts), 'two acceptances');
        expect(statuses.toSorted()).toStrictEqual([200, 401]);
      } finally {
        await b.close();
      }
    });
    // The card's address now is the second client's invitation's: that one seats, the first is dead.
    expect(await grantsOf(at.personId)).toStrictEqual([
      `questionnaire:read@party:${second}`,
      `questionnaire:write@party:${second}`,
    ]);
  });
});
