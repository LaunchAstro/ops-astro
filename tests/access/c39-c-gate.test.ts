// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C39-C gate refusal: client invite, resend, send and accept are held while a real-data installation's gate is open, and revoke never is
/* eslint-disable max-lines-per-function -- each case keeps its schedule in one place */
//
// The first-client gate on a client's login (C39-C gate refusal): giving a
// login and sending its link again are classed `invitation`, and refused,
// writing nothing, while a real-data installation has an item open; the
// accept is refused as the team's is, and a client's link already owed is
// not sent: no token, no attempt, no mail. Ending a client's login, pending
// or accepted, is a stop control, never held by the gate.

import { afterEach, describe, expect, it } from 'vitest';
import { COMMAND_EFFECTS, classOf } from '../../packages/core-wire/src/index.ts';
import {
  sendInvitation,
  sendOwedInvitation,
} from '../../packages/core-custody/src/broker-invitation.ts';
import { workerActor } from '../../packages/core-commands/src/commands/conversation-lifecycle.ts';
import { MAIL } from '../broker/email-world.ts';
import {
  as,
  c,
  codeOf,
  enrol,
  inviteLogin,
  invitedLogin,
  noDatabase,
  placed,
  send,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';
import { NOTHING, seated } from './enrolment-accept-world.ts';

useClientLoginWorld();

/** The installation set to real data with its items open, past the one-way trigger. */
async function realData(mode: 'real' | 'made-up'): Promise<void> {
  await w.db.admin.execute('alter table ops.installation disable trigger installation_one_way');
  await w.db.admin.execute('update ops.installation set mode = $1', [mode]);
  await w.db.admin.execute('alter table ops.installation enable trigger installation_one_way');
}

afterEach(async () => {
  await realData('made-up');
});

describe.skipIf(noDatabase)('the first-client gate on a client login (C39-C gate refusal)', () => {
  it('classes the invite and the resend as invitations, and the revoke as a stop control', () => {
    expect(classOf(COMMAND_EFFECTS['client_login.invite'])).toBe('invitation');
    expect(classOf(COMMAND_EFFECTS['client_login.resend'])).toBe('invitation');
    expect(classOf(COMMAND_EFFECTS['client_login.revoke'])).not.toBe('invitation');
  });

  it('refuses the invite, the resend and the accept while the gate is open, and lets the revoke through', async () => {
    const pending = await placed();
    const { invitationId, token } = await invitedLogin(pending);
    const fresh = await placed();
    await realData('real');
    const count = await w.db.admin.execute('select count(*)::int as n from invitations');
    expect(codeOf(await inviteLogin(c.admin, fresh))).toBe('GATE_SHUT');
    expect(codeOf(await as(c.admin, 'client_login.resend', { clientId: pending.clientId }))).toBe(
      'GATE_SHUT',
    );
    expect(await w.db.admin.execute('select count(*)::int as n from invitations')).toStrictEqual(
      count,
    );
    expect(await enrol(token)).toStrictEqual({ status: 409, body: { code: 'ENROLMENT_NOT_YET' } });
    expect(await seated(invitationId)).toMatchObject({ state: 'pending', ...NOTHING });
    expect(codeOf(await as(c.admin, 'client_login.revoke', { clientId: pending.clientId }))).toBe(
      'applied',
    );
  });

  it("sends no client's link while the gate is open: no token, no attempt, no mail", async () => {
    const at = await placed();
    const made = await inviteLogin(c.admin, at);
    expect(codeOf(made)).toBe('applied');
    const invitationId = String((made as { recordId: string }).recordId);
    const outbox = await w.db.admin.execute(
      'select count(*)::int as n from invitation_delivery_attempts',
    );
    await realData('real');
    expect(await send(invitationId)).toStrictEqual({ ok: false, code: 'GATE_SHUT' });
    const [minted] = await w.db.admin.execute<{ n: number }>(
      `select count(*)::int as n from enrolment_tokens where invitation_id = '${invitationId}'`,
    );
    expect(minted).toStrictEqual({ n: 0 });
    expect(
      await w.db.admin.execute('select count(*)::int as n from invitation_delivery_attempts'),
    ).toStrictEqual(outbox);
    await realData('made-up');
    expect(await send(invitationId)).toMatchObject({ ok: true });
  });

  it("sends no client's link through the provider's hook or the mail unit's worker while the gate is open", async () => {
    const at = await placed();
    const made = await inviteLogin(c.admin, at);
    const invitationId = String((made as { recordId: string }).recordId);
    const worker = await w.db.app.withBusiness(w.alpha, async (tx) => await workerActor(tx));
    const mails = w.provider.outbox.length;
    const attempts = await w.db.admin.execute(
      'select count(*)::int as n from invitation_delivery_attempts',
    );
    await realData('real');
    expect(
      await sendInvitation(w.db.app, w.alpha, invitationId, w.broker, MAIL, 'hook-made-up-1'),
    ).toStrictEqual({ ok: false, code: 'GATE_SHUT' });
    expect(
      await sendOwedInvitation(w.db.app, w.alpha, worker, invitationId, w.broker, MAIL),
    ).toStrictEqual({ ok: false, code: 'GATE_SHUT' });
    const [minted] = await w.db.admin.execute<{ n: number }>(
      'select count(*)::int as n from enrolment_tokens where invitation_id = $1',
      [invitationId],
    );
    expect(minted).toStrictEqual({ n: 0 });
    expect(
      await w.db.admin.execute('select count(*)::int as n from invitation_delivery_attempts'),
    ).toStrictEqual(attempts);
    expect(w.provider.outbox.length).toBe(mails);
  });

  it('lets an accepted login be ended while the gate is open', async () => {
    const at = await placed();
    const { token } = await invitedLogin(at);
    expect((await enrol(token)).status).toBe(200);
    await realData('real');
    expect(codeOf(await as(c.admin, 'client_login.revoke', { clientId: at.clientId }))).toBe(
      'applied',
    );
  });
});
