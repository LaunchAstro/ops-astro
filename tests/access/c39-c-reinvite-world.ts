// SPDX-License-Identifier: AGPL-3.0-only
//
// The re-invite cases' tools: a contact's card corrected through
// `record.update` as the team corrects it, a client's login revoked, the same
// person invited again and accepted through the enrolment route, and what a
// login's bearer is answered at each door that resolves it: a command and a
// read through the executors and through the real API (its verifier over a
// signed token), the admission sign-in asks (`standingOf`), the live
// channel's recheck (`withStanding`), and the sign-in route itself, which
// keeps its one concealing refusal (`c39-c-api-doors.ts`). Every name and
// address is made up.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { standingOf, withStanding } from '../../packages/core-records/src/identity/index.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import { freshSubject, grantTo, type Member } from '../commands/fixture.ts';
import { one } from './enrolment-accept-world.ts';
import { answerOf, bearerOf, posted, signIn } from './c39-c-api-doors.ts';
import {
  as,
  asLogin,
  c,
  codeOf,
  enrol,
  invitedLogin,
  ownerOf,
  readAs,
  w,
  type Placed,
} from './c39-c-world.ts';

/** `record:read` and `record:write` at the client for its administrator, as the team's card needs. */
export async function teamReaches(at: Pick<Placed, 'business' | 'clientId'>): Promise<void> {
  await w.db.app.withBusiness(at.business, async (tx) => {
    for (const action of ['read', 'write'] as const) {
      // oxlint-disable-next-line no-await-in-loop -- two grants, in order
      await grantTo(
        tx,
        ownerOf(at.business),
        action,
        { kind: 'party', id: at.clientId },
        false,
        'record',
      );
    }
  });
}

/** The contacts `record.get` lists on the client, as the team's screen reads them. */
export async function contactsOf(
  at: Pick<Placed, 'business' | 'clientId'>,
): Promise<readonly string[]> {
  await teamReaches(at);
  const read = await readAs(ownerOf(at.business), at.business, 'record.get', {
    recordId: at.clientId,
  });
  expect(codeOf(read), 'record.get').toBe('applied');
  const { contacts } = read as { readonly contacts?: readonly { readonly personId: string }[] };
  return (contacts ?? []).map((each) => each.personId);
}

/** The contact's card corrected through `record.update` as the team corrects it. */
export async function correction(
  at: Placed,
  address: string,
): Promise<{ readonly command: string } & Readonly<Record<string, unknown>>> {
  await teamReaches(at);
  const { revision } = await one<{ revision: string }>(
    'select revision::text as revision from records where id = $1',
    [at.personId],
  );
  return {
    command: 'record.update',
    recordId: at.personId,
    clientRecordId: at.clientId,
    expectedRevision: Number(revision),
    fields: { email: address },
  };
}

/** The contact's card given `address`; the code it answered. */
export async function cardAddress(at: Placed, address: string): Promise<string> {
  const { command, ...body } = await correction(at, address);
  return codeOf(await as(ownerOf(at.business), command, body));
}

/** `client_login.revoke` as the business's administrator; the code it answered. */
export const revoked = async (at: Placed): Promise<string> =>
  codeOf(await as(c.admin, 'client_login.revoke', { clientId: at.clientId }));

/**
 * The login an accepted invitation made, signed in: its own subject, its person, and the acting
 * identity its accept wrote with it (the same transaction's time), never an older one of theirs.
 */
export async function loginOf(invitationId: string, business: string): Promise<Member> {
  const row = await one<{ subject: string; person_id: string; actor_id: string }>(
    `select l.subject, pl.person_id, a.id as actor_id
       from login_provisions p
       join logins l on l.business_id = p.business_id and l.id = p.login_id
       join person_logins pl on pl.business_id = l.business_id and pl.login_id = l.id
       join actors a on a.business_id = pl.business_id and a.person_id = pl.person_id
        and a.kind = 'person' and a.created_at = l.created_at
      where p.invitation_id = $1 and p.business_id = $2`,
    [invitationId, business],
  );
  return { personId: row.person_id, actorId: row.actor_id, presented: freshSubject(row.subject) };
}

/** Invited, sent and accepted on its link: the signed-in login and its invitation. */
export async function acceptedAt(
  at: Placed,
): Promise<{ readonly login: Member; readonly invitationId: string }> {
  const { invitationId, token } = await invitedLogin(at);
  expect((await enrol(token)).status).toBe(200);
  return { login: await loginOf(invitationId, at.business), invitationId };
}

/** A save of one answer, the client login's own write. */
export const answer = async (login: Member, at: Placed): Promise<CommandResult> =>
  await asLogin(login, at.business, 'questionnaire.answer', {
    clientId: at.clientId,
    version: VOICE_V5.version,
    questionCode: 'q_9b3091711feb',
    value: { main: 'an answer', followup: '', note: '' },
  });

/** What each door answers the login's bearer: `applied`, or the refusal's code. */
export async function doorsFor(
  login: Member,
  at: Placed,
): Promise<Readonly<Record<string, string>>> {
  const token = await bearerOf(login);
  const key = at.business === w.bravo ? 'bravo' : 'alpha';
  const apiCommand = answerOf(
    await posted(`/api/b/${key}/questionnaire/answer`, token, {
      operationId: randomUUID(),
      clientId: at.clientId,
      version: VOICE_V5.version,
      questionCode: 'q_9b3091711feb',
      value: { main: 'an answer through the API', followup: '', note: '' },
    }),
  );
  const apiRead = answerOf(
    await posted(`/api/b/${key}/questionnaire/get`, token, { clientId: at.clientId }),
  );
  const command = codeOf(await answer(login, at));
  const read = codeOf(
    await readAs(login, at.business, 'questionnaire.get', { clientId: at.clientId }),
  );
  const standing = await w.db.app.withBusiness(at.business, async (tx) => {
    const found = await standingOf(tx, login.presented, 'required');
    return 'refused' in found ? found.code : 'applied';
  });
  const recheck = await withStanding(
    w.db.app,
    at.business as never,
    login.presented,
    async () => await Promise.resolve('applied' as const),
  );
  return {
    command,
    read,
    standing,
    recheck: typeof recheck === 'string' ? recheck : recheck.code,
    apiCommand,
    apiRead,
    signIn: (await signIn(login)).answer,
  };
}

/** Every door refusing a login whose access ended: the one code, and sign-in's one refusal. */
export const ENDED = {
  command: 'AUTH_ACCESS_ENDED',
  read: 'AUTH_ACCESS_ENDED',
  standing: 'AUTH_ACCESS_ENDED',
  recheck: 'AUTH_ACCESS_ENDED',
  apiCommand: 'AUTH_ACCESS_ENDED',
  apiRead: 'AUTH_ACCESS_ENDED',
  // Sign-in says nothing of why a login cannot enter: one refusal, as for a wrong password.
  signIn: 'AUTH_UNKNOWN_LOGIN',
} as const;

/** Every door admitting a live login. */
export const STANDS = {
  command: 'applied',
  read: 'applied',
  standing: 'applied',
  recheck: 'applied',
  apiCommand: 'applied',
  apiRead: 'applied',
  signIn: 'business',
} as const;
