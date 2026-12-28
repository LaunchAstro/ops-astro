// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Explicit owner renewal retires expired or uncertain first-password links, preserves one live token, and cannot renew a completed password.
/* eslint-disable max-lines-per-function -- complete behavioural cases share one fixture */
import { describe, expect, it } from 'vitest';
import { as, c, codeOf, noDatabase, useClientLoginWorld, w } from './c39-c-world.ts';
import {
  made,
  pass,
  teamAccepted,
  clientAccepted,
  workerOf,
  mailedLinkIn,
  heardFor,
  tokensOf,
  type Accepted,
} from './first-password-world.ts';
import { setWith, usePasswordRoute } from './first-password-route.ts';

useClientLoginWorld();
usePasswordRoute();

async function invitationOf(accepted: Accepted): Promise<string> {
  const [row] = await w.db.admin.execute<{ invitation_id: string }>(
    'select invitation_id from login_provisions where id = $1',
    [accepted.provision],
  );
  return row?.invitation_id ?? '';
}

async function expire(accepted: Accepted): Promise<void> {
  await w.db.admin.execute(
    `update password_reset_tokens set created_at = created_at - interval '73 hours',
       expires_at = expires_at - interval '73 hours' where login_id = $1`,
    [accepted.login],
  );
}

describe.skipIf(noDatabase)('renewing an invited login password link', () => {
  for (const kind of ['team', 'client'] as const) {
    it(`lets an authorised owner replace an expired ${kind} link and use only the new link`, async () => {
      const worker = await workerOf();
      await pass(worker);
      const accepted = await (kind === 'team' ? teamAccepted() : clientAccepted());
      await made(accepted);
      const start = w.provider.received.length;
      await pass(worker);
      const old = mailedLinkIn(heardFor(accepted.address, start)[0]).token;
      await expire(accepted);
      const resent =
        kind === 'team'
          ? await as(c.admin, 'invitation.resend', { invitationId: await invitationOf(accepted) })
          : await as(c.admin, 'client_login.resend', { clientId: accepted.clientId });
      expect(codeOf(resent)).toBe('applied');
      expect(await pass(worker)).toStrictEqual({ ok: true, emails: 1 });
      const fresh = mailedLinkIn(heardFor(accepted.address, start).at(-1)).token;
      expect(fresh === old).toBe(false);
      expect((await tokensOf(accepted)).filter((token) => !token.spent)).toHaveLength(1);
      expect((await setWith(old)).status).toBe(401);
      expect((await setWith(fresh)).status).toBe(200);
      expect(
        codeOf(
          await as(c.admin, 'invitation.resend', { invitationId: await invitationOf(accepted) }),
        ),
      ).not.toBe('applied');
    });
  }

  it('keeps an uncertain live send untouched until its owner requests a fresh link after the delivery fence', async () => {
    const worker = await workerOf();
    await pass(worker);
    const accepted = await teamAccepted();
    await made(accepted);
    await pass(worker);
    await w.db.admin.execute(
      `delete from first_password_link_attempts a using password_reset_tokens t
      where t.id = a.token_id and t.login_id = $1 and a.state <> 'asked'`,
      [accepted.login],
    );
    const invitationId = await invitationOf(accepted);
    expect(codeOf(await as(c.admin, 'invitation.resend', { invitationId }))).not.toBe('applied');
    await w.db.admin.execute(
      `update first_password_link_attempts a
      set observed_at = observed_at - interval '2 minutes' from password_reset_tokens t
      where t.id = a.token_id and t.login_id = $1`,
      [accepted.login],
    );
    expect(await pass(worker)).toStrictEqual({ ok: true, emails: 0 });
    expect(codeOf(await as(c.admin, 'invitation.resend', { invitationId }))).toBe('applied');
    expect(codeOf(await as(c.admin, 'invitation.resend', { invitationId }))).not.toBe('applied');
    expect(await pass(worker)).toStrictEqual({ ok: true, emails: 1 });
    expect((await tokensOf(accepted)).filter((token) => !token.spent)).toHaveLength(1);
  });
  it.each(['worker_lost', 'timeout', 'malformed'])(
    'lets the owner recover a recorded uncertain %s outcome without an automatic resend',
    async (evidence) => {
      const worker = await workerOf();
      await pass(worker);
      const accepted = await teamAccepted();
      await made(accepted);
      const start = w.provider.received.length;
      await pass(worker);
      const old = mailedLinkIn(heardFor(accepted.address, start)[0]).token;
      await w.db.admin.execute(
        `insert into first_password_link_attempts (business_id, id, token_id, state, evidence, observed_at)
      select business_id, gen_random_uuid(), id, 'failed', $2, clock_timestamp() - interval '2 minutes'
      from password_reset_tokens where login_id = $1 and spent_at is null`,
        [accepted.login, evidence],
      );
      expect(await pass(worker)).toStrictEqual({ ok: true, emails: 0 });
      expect(
        codeOf(
          await as(c.admin, 'invitation.resend', { invitationId: await invitationOf(accepted) }),
        ),
      ).toBe('applied');
      expect(await pass(worker)).toStrictEqual({ ok: true, emails: 1 });
      const fresh = mailedLinkIn(heardFor(accepted.address, start).at(-1)).token;
      expect((await setWith(old)).status).toBe(401);
      expect((await setWith(fresh)).status).toBe(200);
    },
  );
});
