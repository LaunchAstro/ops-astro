// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C39-C revoke: a live client login is refused at its next request, a pending one's link dies, the same person is never given a login again under the address their ended login holds, and the login is named on the client where the contacts list no longer lists it
/* eslint-disable max-lines-per-function -- each case keeps its schedule in one place */
//
// A teammate ends a client's login: a pending invitation ends with its link,
// and an accepted login loses its grants and its acting identity in the
// revoke's own transaction, so its live session is refused at its next
// request; the provider's sessions and login are owed to the endings loop.
// The client may then be given a login again, under another address.

import { describe, expect, it } from 'vitest';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import { auditOf } from './c39-t-world.ts';
import {
  as,
  asLogin,
  c,
  codeOf,
  enrol,
  grantsOf,
  inviteLogin,
  invitedLogin,
  newContact,
  noDatabase,
  placed,
  readAs,
  signedIn,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';
import { one } from './enrolment-accept-world.ts';

useClientLoginWorld();

const revoke = async (clientId: string) => await as(c.admin, 'client_login.revoke', { clientId });

describe.skipIf(noDatabase)("a client's login revoked", () => {
  it('ends a live session at its next request, and owes the provider its sessions and login', async () => {
    const at = await placed();
    const { invitationId, token } = await invitedLogin(at);
    expect((await enrol(token)).status).toBe(200);
    const login = await signedIn(invitationId, at.business);
    expect(
      codeOf(await readAs(login, at.business, 'questionnaire.get', { clientId: at.clientId })),
    ).toBe('applied');

    expect(codeOf(await revoke(at.clientId))).toBe('applied');

    const next = await asLogin(login, at.business, 'questionnaire.answer', {
      clientId: at.clientId,
      version: VOICE_V5.version,
      questionCode: 'q_9b3091711feb',
      value: { main: 'after the revoke', followup: '', note: '' },
    });
    expect(codeOf(next)).toBe('AUTH_ACCESS_ENDED');
    expect(
      codeOf(await readAs(login, at.business, 'questionnaire.get', { clientId: at.clientId })),
    ).toBe('AUTH_ACCESS_ENDED');
    expect(await grantsOf(at.personId)).toStrictEqual([]);
    const ended = await one<{ actors: number; endings: number; owed: number; ended: boolean }>(
      `select (select count(*)::int from actors where person_id = i.person_id and active) as actors,
              (select count(*)::int from access_endings e where e.person_id = i.person_id) as endings,
              (select count(*)::int from access_endings e where e.person_id = i.person_id
                  and e.sessions_ended_at is null and e.login_deactivated_at is null) as owed,
              i.login_ended_at is not null as ended
         from invitations i where i.id = $1`,
      [invitationId],
    );
    expect(ended).toStrictEqual({ actors: 0, endings: 1, owed: 1, ended: true });
    expect((await auditOf(invitationId)).map((event) => event.command)).toContain(
      'client_login.revoke',
    );
  });

  it('ends a pending invitation and its link', async () => {
    const at = await placed();
    const { invitationId, token } = await invitedLogin(at);
    expect(codeOf(await revoke(at.clientId))).toBe('applied');
    expect(await enrol(token)).toStrictEqual({
      status: 401,
      body: { code: 'ENROLMENT_LINK_INVALID' },
    });
    expect(await one('select state from invitations where id = $1', [invitationId])).toStrictEqual({
      state: 'revoked',
    });
  });

  it('lets the client be given a login again, under another address', async () => {
    const at = await placed();
    const { token } = await invitedLogin(at);
    expect((await enrol(token)).status).toBe(200);
    expect(codeOf(await revoke(at.clientId))).toBe('applied');
    const next = await newContact(w.alpha, at.clientId);
    expect(codeOf(await inviteLogin(c.admin, { clientId: at.clientId, personId: next }))).toBe(
      'applied',
    );
  });

  it('refuses a resend or revoke when the client has nothing live', async () => {
    const at = await placed();
    for (const command of ['client_login.resend', 'client_login.revoke']) {
      // eslint-disable-next-line no-await-in-loop -- one refusal at a time
      expect(codeOf(await as(c.admin, command, { clientId: at.clientId }))).toBe(
        'TRANSITION_NOT_PERMITTED',
      );
    }
  });

  it("keeps the team's resend and revoke away from a client's invitation", async () => {
    const at = await placed();
    const { invitationId } = await invitedLogin(at);
    for (const command of ['invitation.resend', 'invitation.revoke']) {
      // eslint-disable-next-line no-await-in-loop -- one refusal at a time
      expect(codeOf(await as(c.admin, command, { invitationId }))).toBe('NOT_FOUND');
    }
    expect(
      await one('select state, revision from invitations where id = $1', [invitationId]),
    ).toStrictEqual({ state: 'pending', revision: 1 });
  });

  it('never gives the same person a login again under the address their ended login holds', async () => {
    const at = await placed();
    const { token } = await invitedLogin(at);
    expect((await enrol(token)).status).toBe(200);
    expect(codeOf(await revoke(at.clientId))).toBe('applied');
    expect(codeOf(await inviteLogin(c.admin, at))).toBe('LOGIN_HELD_ELSEWHERE');
    expect(
      await one('select count(*)::int as n from invitations where person_id = $1', [at.personId]),
    ).toStrictEqual({ n: 1 });
  });

  it('names the seated contact on the login, where the contacts list no longer lists them', async () => {
    const at = await placed();
    const { token } = await invitedLogin(at);
    const before = await readAs(c.admin, at.business, 'client_login.get', {
      clientId: at.clientId,
    });
    expect(before).toMatchObject({ login: { state: 'pending', personId: at.personId } });
    expect((await enrol(token)).status).toBe(200);
    const after = await readAs(c.admin, at.business, 'client_login.get', { clientId: at.clientId });
    expect(after).toMatchObject({
      login: { state: 'active', personId: at.personId, expiresAt: null },
    });
    expect(JSON.stringify(after)).not.toContain(at.address);
    const record = await readAs(c.admin, at.business, 'record.get', { recordId: at.clientId });
    expect(JSON.stringify(record)).not.toContain(at.personId);
    const team = await readAs(c.admin, at.business, 'invitation.list', {});
    expect(JSON.stringify(team)).not.toContain(at.address);
  });

  it('ends the login of an archived client', async () => {
    const at = await placed();
    const { token } = await invitedLogin(at);
    expect((await enrol(token)).status).toBe(200);
    await w.db.admin.execute(
      'update clients set archived_at = now(), archived_by_actor_id = $2 where id = $1',
      [at.clientId, c.admin.actorId],
    );
    expect(codeOf(await revoke(at.clientId))).toBe('applied');
    expect(await grantsOf(at.personId)).toStrictEqual([]);
  });
});
