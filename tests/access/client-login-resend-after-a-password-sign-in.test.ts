// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- each case keeps its steps in one place */
//
// A client's resend sends no set-password link once that login has signed in
// with a password. Older logins set their first password before completion was
// stamped, so the resend asks, at the time it is pressed, whether the login has
// a sign-in the API resolved: only a token whose first factor is a password
// resolves there. A session a mailed link opens is refused at the door, so a
// link alone never counts, and a sign-in in another business counts only there.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signBearer, TEST_ISSUER } from '../support/sign-in.ts';
import { answerOf, bearerOf, posted, useApiDoors } from './c39-c-api-doors.ts';
import { as, c, codeOf, noDatabase, signedIn, useClientLoginWorld, w } from './c39-c-world.ts';
import { one } from './enrolment-accept-world.ts';
import {
  clientAccepted,
  heardFor,
  made,
  pass,
  workerOf,
  type Accepted,
} from './first-password-world.ts';

useClientLoginWorld();
useApiDoors();

const keyOf = (business: string): string => (business === w.bravo ? 'bravo' : 'alpha');

async function invitationOf(accepted: Accepted): Promise<string> {
  const row = await one<{ invitation_id: string }>(
    'select invitation_id from login_provisions where id = $1',
    [accepted.provision],
  );
  return row.invitation_id;
}

/** An accepted client login whose first link went out and has since expired. */
async function lapsed(business: string = w.alpha): Promise<Accepted> {
  const worker = await workerOf(business);
  await pass(worker, business);
  const accepted = await clientAccepted(business);
  await made(accepted);
  await pass(worker, business);
  await w.db.admin.execute(
    `update password_reset_tokens set created_at = created_at - interval '73 hours',
       expires_at = expires_at - interval '73 hours' where login_id = $1`,
    [accepted.login],
  );
  return accepted;
}

/** The client signs in with their password and opens their questionnaire through the API. */
async function signInByPassword(accepted: Accepted): Promise<void> {
  const login = await signedIn(await invitationOf(accepted), accepted.business);
  const reply = await posted(
    `/api/b/${keyOf(accepted.business)}/questionnaire/get`,
    await bearerOf(login),
    { clientId: accepted.clientId },
  );
  expect(answerOf(reply)).toBe('applied');
}

/** Sign-ins the business resolved for the login. */
const resolvedFor = async (accepted: Accepted): Promise<number> =>
  (
    await one<{ n: number }>(
      `select count(*)::int as n from authentication_attempts
        where login_id = $1 and outcome = 'resolved'`,
      [accepted.login],
    )
  ).n;

const resendFor = async (accepted: Accepted) =>
  await as(accepted.business === w.bravo ? c.bravoAdmin : c.admin, 'client_login.resend', {
    clientId: accepted.clientId,
  });

describe.skipIf(noDatabase)('resending a client login after a password sign-in', () => {
  it('sends no set-password link to a client who has signed in with a password', async () => {
    const accepted = await lapsed();
    await signInByPassword(accepted);
    expect(await resolvedFor(accepted)).toBeGreaterThan(0);
    const start = w.provider.received.length;

    const resent = await resendFor(accepted);

    expect(codeOf(resent)).toBe('TRANSITION_NOT_PERMITTED');
    expect(JSON.stringify(resent)).toContain('already signed in with a password');
    expect(JSON.stringify(resent)).toContain('Forgot password');
    expect(await pass(await workerOf())).toStrictEqual({ ok: true, emails: 0 });
    expect(heardFor(accepted.address, start)).toHaveLength(0);
  });

  it('still sends a fresh link to a client who has never signed in', async () => {
    const accepted = await lapsed();
    expect(await resolvedFor(accepted)).toBe(0);

    expect(codeOf(await resendFor(accepted))).toBe('applied');
    expect(await pass(await workerOf())).toStrictEqual({ ok: true, emails: 1 });
  });

  it('does not count a session that only a mailed link opened', async () => {
    const accepted = await lapsed();
    const now = Math.floor(Date.now() / 1000);
    for (const method of ['otp', 'recovery', 'magiclink', 'invite']) {
      // oxlint-disable-next-line no-await-in-loop -- one link session at a time
      const token = await signBearer({
        sub: accepted.subject,
        aud: 'authenticated',
        iss: TEST_ISSUER,
        exp: now + 600,
        aal: 'aal1',
        session_id: randomUUID(),
        amr: [{ method, timestamp: now }],
      });
      // oxlint-disable-next-line no-await-in-loop -- one link session at a time
      const reply = await posted('/api/b/alpha/questionnaire/get', token, {
        clientId: accepted.clientId,
      });
      expect(answerOf(reply), method).toBe('AUTH_SESSION_EXPIRED');
    }
    expect(await resolvedFor(accepted)).toBe(0);

    expect(codeOf(await resendFor(accepted))).toBe('applied');
    expect(await pass(await workerOf())).toStrictEqual({ ok: true, emails: 1 });
  });

  it('counts a password sign-in only in the business and for the login it was made in', async () => {
    const here = await lapsed(w.alpha);
    const there = await lapsed(w.bravo);
    await signInByPassword(there);

    expect(codeOf(await resendFor(here))).toBe('applied');
    expect(codeOf(await resendFor(there))).toBe('TRANSITION_NOT_PERMITTED');
  });
});
