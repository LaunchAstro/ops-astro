// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C39-C refusals: an address a teammate or another client holds, a second login for one client, an archived client, a person outside the client's contacts, no access:share at the client, and an agent, each refused writing nothing
/* eslint-disable max-lines-per-function -- each case keeps its world in one place */
//
// Giving a client's contact a login is refused, each by name and writing
// nothing, when: the address is a teammate's login, another client's login
// or pending anywhere; the client already has a live login or invitation; the
// client is archived; the person is not that client's contact or has no
// address on their card; the caller does not hold `access:share` at that
// client; or the caller is an agent, who never holds it.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { executeAgentCommand } from '../../packages/core-commands/src/commands/agent-envelope.ts';
import { declarationOf } from '../../packages/core-wire/src/index.ts';
import { insertAgentActor, insertAgentMapping, insertLogin } from '../identity/fixture.ts';
import { acceptInvitation } from '../../packages/core-commands/src/index.ts';
import { invite, linkIn } from './c39-t-world.ts';
import {
  as,
  c,
  codeOf,
  enrol,
  inviteLogin,
  invitedLogin,
  newClient,
  newContact,
  noDatabase,
  placed,
  send,
  shareAt,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';

useClientLoginWorld();

const COMMANDS = ['client_login.invite', 'client_login.resend', 'client_login.revoke'] as const;

/** Every invitation, grant and login row of both businesses: a refusal moves none. */
async function footprint(): Promise<unknown> {
  return await w.db.admin.execute(
    `select (select count(*)::int from invitations) as invitations,
            (select coalesce(sum(revision), 0)::int from invitations) as moves,
            (select count(*)::int from grants where revoked_at is null) as grants,
            (select count(*)::int from logins) as logins,
            (select count(*)::int from enrolment_tokens) as tokens`,
  );
}

/** The refusal's code for one invite of `at`'s contact by `who`, the footprint unchanged. */
async function refusedWith(
  who: Parameters<typeof inviteLogin>[0],
  at: { readonly clientId: string; readonly personId: string },
): Promise<string> {
  const before = await footprint();
  const code = codeOf(await inviteLogin(who, at));
  expect(await footprint()).toStrictEqual(before);
  return code;
}

describe.skipIf(noDatabase)('a client login refused', () => {
  it("refuses a teammate's address as held: one email, one login", async () => {
    const teammate = `teammate-${randomUUID().slice(0, 8)}@example.test`;
    const id = await invite(c.admin, teammate);
    expect(await send(id)).toMatchObject({ ok: true });
    expect(
      await acceptInvitation(w.db.app, linkIn(w.provider.outbox.at(-1)?.body).token),
    ).toStrictEqual({ ok: true });
    const clientId = await newClient();
    const personId = await newContact(w.alpha, clientId, teammate);
    expect(await refusedWith(c.admin, { clientId, personId })).toBe('LOGIN_HELD_ELSEWHERE');
  });

  it("refuses another client's login, and an address pending in another business, alike", async () => {
    const first = await placed();
    const { token } = await invitedLogin(first);
    expect((await enrol(token)).status).toBe(200);
    const second = await newClient();
    const sameAddress = await newContact(w.alpha, second, first.address);
    expect(await refusedWith(c.admin, { clientId: second, personId: sameAddress })).toBe(
      'LOGIN_HELD_ELSEWHERE',
    );

    const bravo = await placed(w.bravo);
    await invitedLogin(bravo);
    const third = await newClient();
    const pendingElsewhere = await newContact(w.alpha, third, bravo.address);
    expect(await refusedWith(c.admin, { clientId: third, personId: pendingElsewhere })).toBe(
      'LOGIN_HELD_ELSEWHERE',
    );
  });

  it('refuses a second login for one client, pending or accepted', async () => {
    const at = await placed();
    const { token } = await invitedLogin(at);
    const another = await newContact(w.alpha, at.clientId);
    expect(await refusedWith(c.admin, { clientId: at.clientId, personId: another })).toBe(
      'CLIENT_LOGIN_TAKEN',
    );
    expect((await enrol(token)).status).toBe(200);
    expect(await refusedWith(c.admin, { clientId: at.clientId, personId: another })).toBe(
      'CLIENT_LOGIN_TAKEN',
    );
  });

  it('refuses an archived client', async () => {
    const at = await placed();
    await w.db.admin.execute(
      'update clients set archived_at = now(), archived_by_actor_id = $2 where id = $1',
      [at.clientId, c.admin.actorId],
    );
    expect(await refusedWith(c.admin, at)).toBe('CLIENT_ARCHIVED');
  });

  it("refuses a person who is not that client's contact, and a contact with no address", async () => {
    const at = await placed();
    const elsewhere = await placed();
    expect(
      await refusedWith(c.admin, { clientId: at.clientId, personId: elsewhere.personId }),
    ).toBe('NOT_FOUND');
    expect(await refusedWith(c.admin, { clientId: at.clientId, personId: c.member.personId })).toBe(
      'NOT_FOUND',
    );
    expect(await refusedWith(c.admin, { clientId: at.clientId, personId: randomUUID() })).toBe(
      'NOT_FOUND',
    );
    const silent = await newContact(w.alpha, at.clientId, null);
    expect(await refusedWith(c.admin, { clientId: at.clientId, personId: silent })).toBe(
      'FIELD_VALUE_INVALID',
    );
  });

  it('refuses a person without access:share at that client, and admits one holding it there', async () => {
    const at = await placed();
    const other = await placed();
    expect(await refusedWith(c.member, at)).toBe('SCOPE_NOT_GRANTED');
    await shareAt(c.clientSharer, other.clientId);
    expect(await refusedWith(c.clientSharer, at)).toBe('SCOPE_NOT_GRANTED');
    expect(codeOf(await inviteLogin(c.clientSharer, other))).toBe('applied');
    for (const command of ['client_login.resend', 'client_login.revoke']) {
      // eslint-disable-next-line no-await-in-loop -- one refusal at a time
      const before = await footprint();
      // eslint-disable-next-line no-await-in-loop
      expect(codeOf(await as(c.member, command, { clientId: other.clientId }))).toBe(
        'SCOPE_NOT_GRANTED',
      );
      // eslint-disable-next-line no-await-in-loop
      expect(await footprint()).toStrictEqual(before);
    }
  });

  it("refuses an agent: the key is a person's, asked at the client, and never an agent's", async () => {
    for (const command of COMMANDS) {
      expect(declarationOf(command)).toMatchObject({
        collection: 'access',
        action: 'share',
        authorisedOn: 'target',
        agent: 'never',
      });
    }
    const at = await placed();
    const agent = await w.db.app.withBusiness(w.alpha, async (tx) => {
      const actor = await insertAgentActor(tx);
      const subject = `agent-${randomUUID()}`;
      await insertAgentMapping(tx, await insertLogin(tx, subject), actor, c.admin.actorId);
      return { provider: 'supabase' as const, subject };
    });
    const before = await footprint();
    for (const command of COMMANDS) {
      // eslint-disable-next-line no-await-in-loop
      const refused = await executeAgentCommand(w.db.app, w.alpha, agent, undefined, {
        command,
        operationId: randomUUID(),
        clientId: at.clientId,
        ...(command === 'client_login.invite' ? { personId: at.personId } : {}),
      } as never);
      expect(codeOf(refused)).toBe('DELEGATION_EXCLUDES_OPERATION');
    }
    expect(await footprint()).toStrictEqual(before);
  });
});
