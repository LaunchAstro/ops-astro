// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: #1999 D3 proof 20: POST /api/enrol refuses an address another business came to hold with LOGIN_HELD_ELSEWHERE, spending no token and seating nothing, and the same link accepts once the hold ends; an accept whose invitation, token or inviter lapses during its wait after seating is rolled back
/* eslint-disable max-lines-per-function -- each case keeps its schedule in one place */
//
// #1999 D3 where an invitation is accepted: an accept whose address another
// business came to hold after the invitation was sent is refused with the
// one held-elsewhere code through `POST /api/enrol`, spends no token and
// writes nothing; once the hold ends, the same link accepts. And an accept is
// judged again after its last wait: an invitation, token or inviter's
// authority that lapses while it waits after seating rolls the accept back.

import { Hono } from 'hono';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { mountEnrolment } from '../../apps/api/enrolment.ts';
import { acceptInvitation } from '../../packages/core-commands/src/index.ts';
import { advisoryLock, connect } from '../../packages/core-records/src/index.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import { c, noDatabase, useInvitationWorld, w } from './c39-t-world.ts';
import { invited, NOTHING, one, seated } from './enrolment-accept-world.ts';
import { holdIn, release, type HoldKind } from './held-elsewhere-world.ts';

useInvitationWorld();

const server = (): Hono => {
  const app = new Hono();
  mountEnrolment(app, w.db.app);
  return app;
};

const enrolWith = async (app: Hono, token: string) => {
  const response = await app.request('/api/enrol', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  return { status: response.status, text: await response.text() };
};

/** What the accept would have written for this invitation's person, beyond `seated`. */
const identifiersOf = async (invitationId: string) =>
  await one<{ identifiers: number; logins: number }>(
    `select (select count(*)::int from person_identifiers p where p.person_id = i.person_id) as identifiers,
            (select count(*)::int from person_logins p where p.person_id = i.person_id) as logins
       from invitations i where i.id = $1`,
    [invitationId],
  );

/** Resolves once a session of the world's database waits on an advisory lock. */
async function waitingOnALock(): Promise<void> {
  for (let tries = 0; tries < 400; tries += 1) {
    // oxlint-disable-next-line no-await-in-loop -- polled until the accept waits
    const [row] = await w.db.admin.execute<{ n: number }>(
      `select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted
          and database = (select oid from pg_database where datname = current_database())`,
    );
    if ((row?.n ?? 0) > 0) return;
    // oxlint-disable-next-line no-await-in-loop -- polled until the accept waits
    await sleep(25);
  }
  throw new Error('the accept never waited');
}

/**
 * The accept run while alpha's audit chain is held, so it waits after seating; `lapse` runs
 * while it waits, and the chain is let go `forMs` later.
 */
async function acceptAcrossTheChain(token: string, forMs: number): Promise<unknown> {
  const holder = connect(w.db.appUrl);
  try {
    const { accepting } = await holder.withBusiness(w.alpha, async (tx) => {
      await advisoryLock(tx, w.alpha.toLowerCase());
      const started = acceptInvitation(w.db.app, token);
      await Promise.race([waitingOnALock(), started]);
      await sleep(forMs);
      return { accepting: started };
    });
    return await accepting;
  } finally {
    await holder.close();
  }
}

describe.skipIf(noDatabase)('one email, one login, where an invitation is accepted', () => {
  it('an accept whose address came to belong to another business after the invitation was sent is refused with the same code, spends no token and makes no login row', async () => {
    const app = server();
    for (const kind of ['pending', 'teammate', 'client'] as HoldKind[]) {
      // oxlint-disable-next-line no-await-in-loop -- one holder at a time
      const sent = await invited();
      // oxlint-disable-next-line no-await-in-loop
      const hold = await holdIn(w.db.app, w.bravo, sent.address, kind, c.bravoAdmin.actorId);
      // oxlint-disable-next-line no-await-in-loop
      const refused = await enrolWith(app, sent.token);
      expect(refused, kind).toStrictEqual({
        status: 409,
        text: JSON.stringify({ code: 'LOGIN_HELD_ELSEWHERE' }),
      });
      // oxlint-disable-next-line no-await-in-loop
      expect(await seated(sent.id), kind).toStrictEqual({ state: 'pending', ...NOTHING });
      // oxlint-disable-next-line no-await-in-loop
      expect(await identifiersOf(sent.id), kind).toStrictEqual({ identifiers: 0, logins: 0 });
      // The hold ended: the same link accepts.
      // oxlint-disable-next-line no-await-in-loop
      await release(w.db.app, hold);
      // oxlint-disable-next-line no-await-in-loop
      expect(await enrolWith(app, sent.token), kind).toStrictEqual({
        status: 200,
        text: JSON.stringify({ accepted: true }),
      });
      // oxlint-disable-next-line no-await-in-loop
      expect(await seated(sent.id), kind).toMatchObject({ state: 'accepted', spent: 1, logins: 1 });
    }
  });

  it('an accept whose invitation, token or inviter authority lapses while it waits after seating is rolled back and writes nothing', async () => {
    const lapses = {
      invitation: async (id: string) =>
        await w.db.admin.execute(
          `update public.invitations set expires_at = clock_timestamp() + interval '1500 milliseconds'
            where id = $1`,
          [id],
        ),
      token: async (id: string) =>
        await w.db.admin.execute(
          `update public.enrolment_tokens set expires_at = clock_timestamp() + interval '1500 milliseconds'
            where invitation_id = $1`,
          [id],
        ),
    };
    for (const [what, lapse] of Object.entries(lapses)) {
      // oxlint-disable-next-line no-await-in-loop -- one schedule at a time
      const sent = await invited();
      // oxlint-disable-next-line no-await-in-loop
      await lapse(sent.id);
      // oxlint-disable-next-line no-await-in-loop
      const answer = await acceptAcrossTheChain(sent.token, 2500);
      expect(answer, what).toStrictEqual({ ok: false, code: 'ENROLMENT_LINK_INVALID' });
      // oxlint-disable-next-line no-await-in-loop
      expect(await seated(sent.id), what).toStrictEqual({ state: 'pending', ...NOTHING });
    }
    // The inviter's access:share runs out during the wait.
    const inviter: Member = await enrol(w.db.app, w.alpha, 'Ines Inviter');
    await w.db.app.withBusiness(w.alpha, async (tx) => {
      await grantTo(tx, inviter, 'share', undefined, false, 'access');
    });
    const sent = await invited(inviter);
    await w.db.admin.execute(
      `update public.grants set expires_at = clock_timestamp() + interval '1500 milliseconds'
        where subject_id in ($1, $2) and collection = 'access'`,
      [inviter.personId, inviter.actorId],
    );
    expect(await acceptAcrossTheChain(sent.token, 2500)).toStrictEqual({
      ok: false,
      code: 'ENROLMENT_LINK_INVALID',
    });
    expect(await seated(sent.id)).toStrictEqual({ state: 'pending', ...NOTHING });
  });
});
