// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: #1999 D3 proof 21: the endings pass with the real adapter refuses a provision the provider holds for another id with one LOGIN_HELD_ELSEWHERE audit event, the accept's subject kept and the mapping off so the lookup frees the address; a late taken writes nothing; an agent alias refused at another business tells it nothing beyond the refusal
/* eslint-disable max-lines-per-function -- each case keeps its provider and reads in one place */
//
// #1999 D3 where a login is made at the provider: the endings loop's pass
// (`retryOwedSteps`) asks the real adapter to make an accepted invitation's
// login; when the provider already holds a user for the address under
// another id, the provision is refused with the rule's name. The login row
// keeps the accept's subject, its person mapping is switched off (the login
// has no provider account and can never sign in), and one refused audit
// event names `LOGIN_HELD_ELSEWHERE`; the lookup no longer counts the address
// for that business. A fresh address is provisioned as before. A late
// `taken` after another settle stamped the row done writes nothing. An
// address an agent uses in one business, refused at another's provisioning,
// tells that business nothing beyond the one refusal.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { retryOwedSteps } from '../../apps/endings/pass.ts';
import {
  acceptInvitation,
  settleLoginProvisions,
  type LoginProvider,
  type ProviderAnswer,
} from '../../packages/core-commands/src/index.ts';
import type { BusinessId } from '../../packages/core-records/src/index.ts';
import { agentOwnedBy } from '../commands/fixture.ts';
import { insertAgentMapping, insertLogin } from '../identity/fixture.ts';
import { as, c, linkIn, noDatabase, send, useInvitationWorld, w } from './c39-t-world.ts';
import { invited, one } from './enrolment-accept-world.ts';
import { startUsersStandIn, type StandInUsers } from './provider-users-standin.ts';

useInvitationWorld();

let standIn: StandInUsers;
beforeAll(async () => {
  standIn = await startUsersStandIn();
});
afterAll(async () => {
  await standIn?.close();
});

/** An invitation in `business`, accepted: its owed row, the login, its subject and the address. */
async function accepted(business: BusinessId = w.alpha) {
  const who = business === w.alpha ? c.admin : c.bravoAdmin;
  const sent = await invited(who, 'member', business);
  expect(await acceptInvitation(w.db.app, sent.token)).toStrictEqual({ ok: true });
  const row = await one<{ id: string; login_id: string; subject: string }>(
    `select p.id, p.login_id, l.subject from login_provisions p
       join logins l on l.business_id = p.business_id and l.id = p.login_id
      where p.invitation_id = $1`,
    [sent.id],
  );
  return { ...row, address: sent.address, business };
}

/** Whether a business other than `asking` holds `address`, as the lookup answers it. */
const heldFor = async (asking: BusinessId, address: string): Promise<boolean> => {
  const [row] = await w.db.app.withBusiness(
    asking,
    async (tx) =>
      await tx.query<{ held: boolean }>('select public.login_address_held_elsewhere($1) as held', [
        address,
      ]),
  );
  return row?.held === true;
};

const eventsOf = async (loginId: string) =>
  await w.db.admin.execute<{ command: string; outcome: string; refusal_code: string | null }>(
    `select command, outcome, refusal_code from public.audit_events
      where subject_record_id = $1 order by seq`,
    [loginId],
  );

const stateOf = async (id: string) =>
  (await one<{ state: string }>('select state from login_provisions where id = $1', [id])).state;

const mappingOf = async (loginId: string) =>
  await one<{ active: boolean; dated: boolean }>(
    `select active, deactivated_at is not null as dated from person_logins where login_id = $1`,
    [loginId],
  );

const unused = async (): Promise<ProviderAnswer<void>> =>
  await Promise.resolve({ ok: false, fault: 'unreachable' });

/** One answer from a provider, after `delayMs`. */
function answering(value: 'made' | 'taken', delayMs = 0): LoginProvider {
  return {
    endSessions: unused,
    deactivate: unused,
    createUser: async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delayMs);
      });
      return { ok: true, value };
    },
  };
}

describe.skipIf(noDatabase)('one email, one login, where the provider makes the login', () => {
  it('provisioning refuses an address the provider already holds a user for, marks the provision refused with the rule name, and writes no subject into the login row; a fresh address is provisioned as today', async () => {
    const owed = await accepted(w.bravo);
    // The provider holds a user for the address under an id that is not ours.
    standIn.users.set(owed.address, randomUUID());
    expect(await heldFor(w.alpha, owed.address)).toBe(true);
    await retryOwedSteps(w.db.admin, w.db.app, standIn.provider, 0);
    expect(await stateOf(owed.id)).toBe('held');
    expect(await eventsOf(owed.login_id)).toEqual([
      { command: 'login.create', outcome: 'applied', refusal_code: null },
      { command: 'login.create', outcome: 'refused', refusal_code: 'LOGIN_HELD_ELSEWHERE' },
    ]);
    const login = await one<{ subject: string }>('select subject from logins where id = $1', [
      owed.login_id,
    ]);
    expect(login.subject).toBe(owed.subject);
    expect(await mappingOf(owed.login_id)).toEqual({ active: false, dated: true });
    // The login can never sign in, so bravo no longer holds the address.
    expect(await heldFor(w.alpha, owed.address)).toBe(false);
    // Another pass asks nothing more and writes nothing more.
    const asked = standIn.asked.length;
    await retryOwedSteps(w.db.admin, w.db.app, standIn.provider, 0);
    expect(standIn.asked.length).toBe(asked);
    expect(await eventsOf(owed.login_id)).toHaveLength(2);

    // Control, green before the rule: a fresh address is made, its mapping kept.
    const fresh = await accepted(w.bravo);
    await retryOwedSteps(w.db.admin, w.db.app, standIn.provider, 0);
    expect(await stateOf(fresh.id)).toBe('done');
    expect(standIn.users.get(fresh.address)).toBe(fresh.subject);
    expect(await mappingOf(fresh.login_id)).toEqual({ active: true, dated: false });
    expect((await eventsOf(fresh.login_id)).map((event) => event.outcome)).toStrictEqual([
      'applied',
    ]);
  });

  it('a late taken answer after another settle stamped the provision done writes no refusal and keeps the mapping', async () => {
    const owed = await accepted();
    const late = settleLoginProvisions(w.db.app, w.alpha, answering('taken', 2500), {
      only: [owed.id],
      claimSeconds: 1,
    });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 1300);
    });
    await settleLoginProvisions(w.db.app, w.alpha, answering('made'), {
      only: [owed.id],
      claimSeconds: 1,
    });
    await late;
    expect(await stateOf(owed.id)).toBe('done');
    expect((await eventsOf(owed.login_id)).map((event) => event.outcome)).toStrictEqual([
      'applied',
    ]);
    expect(await mappingOf(owed.login_id)).toEqual({ active: true, dated: false });
  });

  it('an agent alias held in one business, refused by the provider at another business provisioning, tells that business nothing beyond the one refusal', async () => {
    // Alpha's agent signs in under a provider user whose address is the alias.
    const alias = `agent-alias-${randomUUID().slice(0, 8)}@example.test`;
    const agentSubject = randomUUID();
    const agentName = `Alias Agent ${randomUUID().slice(0, 6)}`;
    const agent = await agentOwnedBy(w.db.app, w.alpha, c.admin.personId, agentName);
    await w.db.app.withBusiness(w.alpha, async (tx) => {
      const loginId = await insertLogin(tx, agentSubject);
      await insertAgentMapping(tx, loginId, agent, c.admin.actorId);
    });
    standIn.users.set(alias, agentSubject);
    // Bravo invites and seats the alias: agent addresses are outside the invite-time check.
    const made = await as(c.bravoAdmin, 'invitation.create', {
      name: 'Al Alias',
      email: alias,
      role: 'member',
    });
    const invitationId = String((made as { recordId?: unknown }).recordId);
    expect(await send(invitationId, w.bravo)).toMatchObject({ ok: true });
    const { token } = linkIn(w.provider.outbox.at(-1)?.body);
    expect(await acceptInvitation(w.db.app, token)).toStrictEqual({ ok: true });
    const { login_id: loginId, id } = await one<{ login_id: string; id: string }>(
      'select login_id, id from login_provisions where invitation_id = $1',
      [invitationId],
    );
    const before = standIn.asked.length;
    await retryOwedSteps(w.db.admin, w.db.app, standIn.provider, 0);
    expect(await stateOf(id)).toBe('held');
    // The provider was asked to make bravo's user and to read bravo's own id back, nothing else.
    expect(standIn.asked.slice(before).every((path) => !path.includes(agentSubject))).toBe(true);
    // Bravo's one refusal, on its own login.
    const refusals = await w.db.app.withBusiness(
      w.bravo,
      async (tx) =>
        await tx.query<{ subject_record_id: string; refusal_code: string }>(
          `select subject_record_id, refusal_code from audit_events
            where business_id = $1 and outcome = 'refused' and command = 'login.create'
              and subject_record_id = $2`,
          [w.bravo, loginId],
        ),
    );
    expect(refusals).toEqual([
      { subject_record_id: loginId, refusal_code: 'LOGIN_HELD_ELSEWHERE' },
    ]);
    // Nothing bravo can read names alpha, the agent, its name, its login or its provider user.
    const readable = await w.db.app.withBusiness(w.bravo, async (tx) => {
      const tables = [
        'audit_events',
        'login_provisions',
        'logins',
        'person_logins',
        'invitations',
        'people',
        'person_identifiers',
        'actors',
        'actor_logins',
      ];
      const parts = await Promise.all(
        tables.map(
          async (table) =>
            await tx.query<{ t: string | null }>(
              `select string_agg(to_jsonb(x)::text, ' ') as t from public.${table} x`,
            ),
        ),
      );
      return parts.map((rows) => rows[0]?.t ?? '').join(' ');
    });
    for (const secret of [w.alpha, agent, agentName, agentSubject]) {
      expect(readable).not.toContain(secret);
    }
  });
});
