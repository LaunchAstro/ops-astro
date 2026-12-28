// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: The revoke ends a client login whose mapping is already off only while no one else stands on it: a login now mapped, active, to another member or an agent is not ended or banned and still resolves for its holder, and two switched-off mappings of one login make one ending
/* eslint-disable max-lines-per-function -- each case keeps its steps in one place */
//
// The revoke ends a client login whose mapping is already off only while no
// one else stands on that login. Mapping history the schema allows, though no
// product path writes it today, is held to that: a login the client's person
// was once mapped to and that is now mapped, active, to another member or to
// an agent is not ended and not banned, and its holder still resolves; two
// switched-off mappings of one login make one ending. Every name and address
// is made up.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { retryOwedSteps } from '../../apps/endings/pass.ts';
import type { BusinessId } from '../../packages/core-records/src/index.ts';
import { resolveAgentLogin } from '../../packages/core-records/src/identity/agent-login.ts';
import { resolveLogin } from '../../packages/core-records/src/identity/login-resolution.ts';
import { agentOwnedBy, freshSubject } from '../commands/fixture.ts';
import {
  insertActor,
  insertAgentMapping,
  insertMapping,
  insertMembership,
  insertPerson,
} from '../identity/fixture.ts';
import {
  as,
  c,
  codeOf,
  noDatabase,
  placed,
  useClientLoginWorld,
  w,
  type Placed,
} from './c39-c-world.ts';
import { one } from './enrolment-accept-world.ts';
import { acceptedAt } from './c39-c-reinvite-world.ts';
import { startUsersStandIn, type StandInUsers } from './provider-users-standin.ts';

useClientLoginWorld();

let standIn: StandInUsers;
beforeAll(async () => {
  standIn = await startUsersStandIn();
});
afterAll(async () => {
  await standIn?.close();
});

type Taken = { readonly login_id: string; readonly subject: string };

/** A client login accepted at `at` and refused by the provider as taken: its mapping off. */
async function takenAt(at: Placed): Promise<Taken> {
  standIn.users.set(at.address.toLowerCase(), randomUUID());
  const first = await acceptedAt(at);
  await retryOwedSteps(w.db.admin, w.db.app, standIn.provider, 0);
  const taken = await one<Taken & { readonly active: boolean }>(
    `select p.login_id, l.subject, pl.active from login_provisions p
       join logins l on l.business_id = p.business_id and l.id = p.login_id
       join person_logins pl on pl.business_id = p.business_id and pl.login_id = p.login_id
      where p.invitation_id = $1`,
    [first.invitationId],
  );
  expect(taken.active).toBe(false);
  return { login_id: taken.login_id, subject: taken.subject };
}

/** The revoke as the business's administrator: the endings it wrote. */
async function revokedWith(at: Placed): Promise<readonly string[]> {
  const answer = await as(c.admin, 'client_login.revoke', { clientId: at.clientId });
  expect(codeOf(answer)).toBe('applied');
  return ('detail' in answer ? answer.detail['endingIds'] : undefined) as readonly string[];
}

const endingsOf = async (loginId: string): Promise<number> =>
  (
    await one<{ n: number }>('select count(*)::int as n from access_endings where login_id = $1', [
      loginId,
    ])
  ).n;

describe.skipIf(noDatabase)('a switched-off client login another stands on, revoked', () => {
  it('a login now mapped to another member is not ended, not banned, and still resolves for them', async () => {
    const at = await placed();
    const taken = await takenAt(at);
    const holder = await w.db.app.withBusiness(at.business, async (tx) => {
      const other = await insertPerson(tx, 'Robin Current Holder');
      await insertActor(tx, other);
      await insertMembership(tx, other);
      await insertMapping(tx, taken.login_id, other, c.admin.actorId);
      return other;
    });

    expect(await revokedWith(at)).toStrictEqual([]);
    await retryOwedSteps(w.db.admin, w.db.app, standIn.provider, 0);
    expect(await endingsOf(taken.login_id)).toBe(0);
    expect(standIn.banned.has(taken.subject)).toBe(false);
    const session = await w.db.app.withBusiness(
      at.business as BusinessId,
      async (tx) => await resolveLogin(tx, freshSubject(taken.subject)),
    );
    expect(session).toMatchObject({ personId: holder });
  });

  it('a login now mapped to an agent is not ended, not banned, and still resolves for it', async () => {
    const at = await placed();
    const taken = await takenAt(at);
    const agent = await agentOwnedBy(w.db.app, at.business, c.admin.personId, 'Proof Agent');
    await w.db.app.withBusiness(at.business, async (tx) => {
      await insertAgentMapping(tx, taken.login_id, agent, c.admin.actorId);
    });

    expect(await revokedWith(at)).toStrictEqual([]);
    await retryOwedSteps(w.db.admin, w.db.app, standIn.provider, 0);
    expect(await endingsOf(taken.login_id)).toBe(0);
    expect(standIn.banned.has(taken.subject)).toBe(false);
    const session = await w.db.app.withBusiness(
      at.business as BusinessId,
      async (tx) => await resolveAgentLogin(tx, freshSubject(taken.subject)),
    );
    expect(session).not.toHaveProperty('code');
  });

  it('two switched-off mappings of one login make one ending', async () => {
    const at = await placed();
    const taken = await takenAt(at);
    await w.db.app.withBusiness(at.business, async (tx) => {
      await insertMapping(tx, taken.login_id, at.personId, c.admin.actorId, false);
    });

    expect(await revokedWith(at)).toHaveLength(1);
    expect(await endingsOf(taken.login_id)).toBe(1);
  });
});
