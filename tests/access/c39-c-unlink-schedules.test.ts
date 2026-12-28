// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C39-C unlink against acceptance: a contact unlinked while the acceptance of their invitation waits on the client's row or the person's row is never seated
/* eslint-disable max-lines, max-lines-per-function -- each schedule keeps its interleaving in one place */
//
// A client's contact unlinked while the acceptance of their invitation waits,
// each on a connection of its own: the acceptance judges the contact after
// its last wait, so it seats nothing on a contact the client no longer has.
//
// - The acceptance waits on the client's row, held by a real unlink paused on
//   the business's audit chain after it ended the link.
// - The acceptance waits on the person's row. A real unlink takes the client's
//   row first, which the acceptance then holds, so no real unlink of that
//   client can hold the person's row here. The unlink's own write stands in,
//   on a connection holding the person's row: this pins that the contact is
//   read after the person's row is taken, not before.
// - The real writer that can hold the person's row here: a teammate correcting
//   the card through another client the person is also a contact of. The
//   acceptance, judged after that wait, refuses the old address.
//
// Each pause is read from the database before it is let go: who holds which
// lock, and who waits, in which statement, on whom. Every name and address is
// made up.

import { describe, expect, it } from 'vitest';
import { grantTo } from '../commands/fixture.ts';
import {
  addressFor,
  c,
  codeOf,
  enrol,
  invitedLogin,
  newClient,
  noDatabase,
  placed,
  useClientLoginWorld,
  w,
  type Placed,
} from './c39-c-world.ts';
import { act, holding, twoConnections, type Held, within } from './c39-c-race-world.ts';
import { enrolAnswered, holderRunning, rowHolder, waitingOn } from './c39-c-pause-world.ts';
import { one } from './enrolment-accept-world.ts';

useClientLoginWorld();

/** The audit chain's key for a business, as its trigger takes it. */
const CHAIN = 'select pg_advisory_xact_lock(hashtextextended($1::text, 0))';

/** The acceptance's lock on its client's row (`invitation-seat.ts`). */
const ACCEPT_CLIENT_LOCK = 'select id from clients where business_id = $1 and id = $2 for update';

/** The acceptance's lock on the person's row, after the client's (`invitation-seat.ts`). */
const ACCEPT_PERSON_LOCK =
  'select id from people where business_id = $1 and id = $2 for no key update';

/** The unlink's own write: the person's row locked, then that one contact link ended as `endContact` ends it. */
const LINK_ENDED = `with person as (
     select id from people where business_id = $1 and id = $2 for update)
   select public.end_contact_link(l.id, $4::uuid) from live_record_links l
    where l.business_id = $1 and l.link_type = 'contact' and l.from_record_id = $3
      and l.to_record_id = (select id from person)`;

/** The dead-link answer the enrolment page reads. */
const DEAD = { status: 401, body: { code: 'ENROLMENT_LINK_INVALID' } };

/** `record:write` at the client for the administrator, who edits its contacts here. */
async function editsContacts(clientId: string): Promise<void> {
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, c.admin, 'write', { kind: 'party', id: clientId }, false, 'record');
  });
}

/** A lock held for the case, let go once, and let go whatever the case does. */
async function released<T>(held: Held, work: (held: Held) => Promise<T>): Promise<T> {
  let done = false;
  const once: Held = {
    release: async () => {
      if (done) return;
      done = true;
      await held.release();
    },
  };
  try {
    return await work(once);
  } finally {
    await once.release().catch(() => null);
  }
}

/**
 * Every row an accept writes, or changes, for this person, invitation and business: the
 * invitation and its links, the business's logins, and the person's memberships, actors,
 * mappings, grants (revoked ones too) and provisions, and the accept's and login's audit.
 */
async function acceptState(at: Placed, invitationId: string): Promise<Record<string, unknown>> {
  return await one(
    `select (select row_to_json(i) from (
               select state, revision, ended_at, login_ended_at, expires_at
                 from invitations where id = $2) i) as invitation,
            (select coalesce(json_agg(t order by t.id), '[]') from (
               select id, spent_at, expires_at from enrolment_tokens where invitation_id = $2) t)
              as links,
            (select count(*)::int from logins where business_id = $3) as logins,
            (select count(*)::int from memberships where person_id = $1) as memberships,
            (select count(*)::int from actors where person_id = $1) as actors,
            (select count(*)::int from person_logins where person_id = $1) as mappings,
            (select count(*)::int from grants g
              where (g.subject_kind = 'person' and g.subject_id = $1)
                 or (g.subject_kind = 'actor'
                     and g.subject_id in (select id from actors where person_id = $1))) as grants,
            (select count(*)::int from login_provisions where invitation_id = $2) as provisions,
            (select count(*)::int from audit_events
              where business_id = $3 and command in ('invitation.accept', 'login.create'))
              as audited`,
    [at.personId, invitationId, at.business],
  );
}

/** The person's identifiers as stored, each with its review and observation. */
async function identifiers(personId: string): Promise<readonly Record<string, unknown>[]> {
  return await w.db.admin.execute(
    `select id, kind, value, source_system, review_state, retired_at, last_observed_at
       from person_identifiers where person_id = $1 order by id`,
    [personId],
  );
}

/** The client's contact link to the person: whether it is live, and how it ended. */
async function linkOf(at: Placed): Promise<Record<string, unknown>> {
  return await one(
    `select count(*) filter (where ended_at is null)::int as live,
            count(*) filter (where ended_at is not null and ended_by_actor_id = $3
                               and not is_main)::int as ended
       from record_links
      where link_type = 'contact' and from_record_id = $1 and to_record_id = $2`,
    [at.clientId, at.personId, c.admin.actorId],
  );
}

/** Each identifier's review state, by its id. */
const reviewsOf = (rows: readonly Record<string, unknown>[]): Map<unknown, unknown> =>
  new Map(rows.map((row) => [row['id'], row['review_state']]));

describe.skipIf(noDatabase)("a client's contact unlinked while their acceptance waits", () => {
  it("an unlink committed while the acceptance waits on the client's row seats nothing", async () => {
    const at = await placed();
    const { invitationId, token } = await invitedLogin(at);
    await editsContacts(at.clientId);
    const before = await acceptState(at, invitationId);
    const cards = await identifiers(at.personId);
    await twoConnections(async (a, b) => {
      await released(await holding(w.alpha, CHAIN, [w.alpha]), async (chain) => {
        const holder = await holderRunning(CHAIN, 'the audit chain is held');
        const unlinking = act(a, w.alpha, c.admin, 'record.unlink', {
          recordId: at.clientId,
          contactRecordId: at.personId,
        });
        const unlink = await waitingOn(holder, 'advisory', 'the unlink waits on the audit chain');
        expect(await rowHolder('clients', at.clientId), "the unlink holds the client's row").toBe(
          unlink.pid,
        );
        expect(await rowHolder('people', at.personId), "the unlink holds the person's row").toBe(
          unlink.pid,
        );
        const accepting = enrolAnswered(b, token);
        await waitingOn(
          unlink,
          'row',
          "the acceptance waits on the client's row, held by the unlink",
          ACCEPT_CLIENT_LOCK,
        );
        await chain.release();
        expect(codeOf(await within(unlinking, 'unlink'))).toBe('applied');
        expect(await within(accepting, 'accept')).toStrictEqual(DEAD);
      });
    });
    expect(await acceptState(at, invitationId)).toStrictEqual(before);
    expect(await identifiers(at.personId)).toStrictEqual(cards);
    expect(await linkOf(at)).toStrictEqual({ live: 0, ended: 1 });
    expect(await enrol(token), 'the link stays dead').toMatchObject(DEAD);
  });

  it("a link ended while the acceptance waits on the person's row seats nothing", async () => {
    const at = await placed();
    const { invitationId, token } = await invitedLogin(at);
    const before = await acceptState(at, invitationId);
    const cards = await identifiers(at.personId);
    await twoConnections(async (b) => {
      const ending = await holding(w.alpha, LINK_ENDED, [
        w.alpha,
        at.personId,
        at.clientId,
        c.admin.actorId,
      ]);
      await released(ending, async (link) => {
        const writer = await holderRunning(LINK_ENDED, "the link's end is written and held");
        expect(await rowHolder('people', at.personId), "the writer holds the person's row").toBe(
          writer.pid,
        );
        expect(await rowHolder('clients', at.clientId), "no one holds the client's row").toBe(
          undefined,
        );
        const accepting = enrolAnswered(b, token);
        const accept = await waitingOn(
          writer,
          'row',
          "the acceptance waits on the person's row, held by the writer",
          ACCEPT_PERSON_LOCK,
        );
        expect(
          await rowHolder('clients', at.clientId),
          "the waiting acceptance holds the client's row",
        ).toBe(accept.pid);
        await link.release();
        expect(await within(accepting, 'accept')).toStrictEqual(DEAD);
      });
    });
    expect(await acceptState(at, invitationId)).toStrictEqual(before);
    expect(await identifiers(at.personId)).toStrictEqual(cards);
    expect(await linkOf(at)).toStrictEqual({ live: 0, ended: 1 });
    expect(await enrol(token), 'the link stays dead').toMatchObject(DEAD);
  });

  it("a card corrected through another client while the acceptance waits on the person's row seats nothing", async () => {
    const at = await placed();
    const { invitationId, token } = await invitedLogin(at);
    const other = await newClient(w.alpha);
    await w.db.admin.execute(
      `insert into record_links (business_id, id, link_type, from_record_id, to_record_id, is_main)
       values ($1, gen_random_uuid(), 'contact', $2, $3, false)`,
      [w.alpha, other, at.personId],
    );
    await editsContacts(other);
    const { revision } = await one<{ revision: number }>(
      'select revision from records where id = $1',
      [at.personId],
    );
    const before = await acceptState(at, invitationId);
    const cards = await identifiers(at.personId);
    await twoConnections(async (a, b) => {
      await released(await holding(w.alpha, CHAIN, [w.alpha]), async (chain) => {
        const holder = await holderRunning(CHAIN, 'the audit chain is held');
        const correcting = act(a, w.alpha, c.admin, 'record.update', {
          recordId: at.personId,
          clientRecordId: other,
          expectedRevision: Number(revision),
          fields: { email: addressFor('corrected') },
        });
        const edit = await waitingOn(holder, 'advisory', 'the correction waits on the audit chain');
        expect(
          await rowHolder('people', at.personId),
          "the correction holds the person's row",
        ).toBe(edit.pid);
        expect(
          await rowHolder('clients', at.clientId),
          "no one holds the invited client's row",
        ).toBe(undefined);
        const accepting = enrolAnswered(b, token);
        const accept = await waitingOn(
          edit,
          'row',
          "the acceptance waits on the person's row, held by the correction",
          ACCEPT_PERSON_LOCK,
        );
        expect(
          await rowHolder('clients', at.clientId),
          "the waiting acceptance holds the invited client's row",
        ).toBe(accept.pid);
        await chain.release();
        expect(codeOf(await within(correcting, 'correction'))).toBe('applied');
        expect(await within(accepting, 'accept')).toStrictEqual(DEAD);
      });
    });
    expect(await acceptState(at, invitationId)).toStrictEqual(before);
    // The correction changes the card's identifiers; the accept confirms none of them.
    const after = await identifiers(at.personId);
    expect(after.filter((row) => row['source_system'] === 'invitation')).toStrictEqual([]);
    const was = reviewsOf(cards);
    for (const [id, state] of reviewsOf(after)) {
      if (was.has(id)) expect(state, `identifier ${String(id)} review`).toBe(was.get(id));
    }
    expect(await enrol(token), 'the link stays dead').toMatchObject(DEAD);
  });
});
