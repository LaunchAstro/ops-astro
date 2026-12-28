// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: A client login's resend sends no set-password link once that login has signed in with a password; a login that never signed in still gets a fresh link, a session only a mailed link opened counts for nothing, and a sign-in counts only in its own business
/* eslint-disable max-lines-per-function -- each case keeps its steps in one place */
//
// A client's resend sends no set-password link once that login has signed in
// with a password. Older logins set their first password before completion was
// stamped, so the resend asks, at the time it is pressed, whether the login has
// a sign-in the API resolved: only a token whose first factor is a password
// resolves there. A session a mailed link opens is refused at the door, so a
// link alone never counts, and a sign-in in another business counts only there.
// When that read fails in the database, nothing is sent and the owner is told so.

import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { executeCommand } from '../../packages/core-commands/src/index.ts';
import type { Database, TransactionQuery } from '../../packages/core-records/src/index.ts';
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

/** Text only the resend's password sign-in read carries. */
const SIGN_IN_READ = "a.owner = 'person_login' and a.outcome = 'resolved'";

/**
 * The world's database with the resend's sign-in read raising `code` in the server, inside the
 * command's own transaction, the first `times` it is sent; and how often it was sent.
 */
function readFails(code: string, times: number): { database: Database; sent: () => number } {
  let sent = 0;
  const failing = (tx: TransactionQuery): TransactionQuery => ({
    businessId: tx.businessId,
    query: async <Row>(text: string, parameters?: readonly unknown[]) => {
      if (!text.includes(SIGN_IN_READ)) return await tx.query<Row>(text, parameters);
      sent += 1;
      return sent > times
        ? await tx.query<Row>(text, parameters)
        : await tx.query<Row>(
            `do $$ begin raise exception 'made to fail' using errcode = '${code}'; end $$`,
          );
    },
    savepoint: async (work) => await tx.savepoint(async (inner) => await work(failing(inner))),
  });
  const { app } = w.db;
  const database: Database = {
    log: app.log,
    close: async () => await app.close(),
    withBusiness: async (business, work, options) =>
      await app.withBusiness(business, async (tx) => await work(failing(tx)), options),
  };
  return { database, sent: () => sent };
}

/** The resend as alpha's administrator on `database`, under `operationId`. */
const resendOn = async (database: Database, accepted: Accepted, operationId: string) =>
  await executeCommand(database, w.alpha, c.admin.presented, 'api', {
    command: 'client_login.resend',
    operationId,
    clientId: accepted.clientId,
  } as never);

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

  it('answers in plain words and sends nothing when the sign-in read fails', async () => {
    const accepted = await lapsed();
    const { database, sent } = readFails('42501', 1);
    const operationId = randomUUID();
    const warned = vi.spyOn(console, 'warn').mockReturnValue();
    const logged = await resendOn(database, accepted, operationId)
      .then((resent) => {
        expect(codeOf(resent)).toBe('TRANSITION_NOT_PERMITTED');
        expect(JSON.stringify(resent)).toContain('could not check');
        return warned.mock.calls.flat().join(' ');
      })
      .finally(() => {
        warned.mockRestore();
      });

    expect(sent()).toBe(1);
    expect(logged).toContain('42501');
    // The transaction went on: the refusal is audited, once, and no failed attempt beside it.
    const audited = await one<{ said: string }>(
      `select string_agg(outcome || ' ' || coalesce(refusal_code, ''), ', ') as said
         from audit_events where operation_id = $1`,
      [operationId],
    );
    expect(audited.said).toBe('refused TRANSITION_NOT_PERMITTED');
    expect(await pass(await workerOf())).toStrictEqual({ ok: true, emails: 0 });

    expect(codeOf(await resendFor(accepted))).toBe('applied');
    expect(await pass(await workerOf())).toStrictEqual({ ok: true, emails: 1 });
  });

  it('tries the resend once more when the sign-in read lost a deadlock', async () => {
    const accepted = await lapsed();
    const { database, sent } = readFails('40P01', 1);

    expect(codeOf(await resendOn(database, accepted, randomUUID()))).toBe('applied');
    expect(sent()).toBe(2);
    expect(await pass(await workerOf())).toStrictEqual({ ok: true, emails: 1 });
  });
});
