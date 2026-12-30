// SPDX-License-Identifier: AGPL-3.0-only
//
// The world the client-login cases share, one per test file: the invitation
// world (two businesses, the mock outbox, custody and the broker, and its
// cast) and in it real clients, each with its client record and contacts
// whose cards carry a made-up address. A client login is invited through the
// person envelope, sent through the one invitation send, and accepted on its
// link through the enrolment route; then it signs in as the provider's
// subject the accept wrote. Every name and address is made up.

import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { beforeAll, expect } from 'vitest';
import { mountEnrolment } from '../../apps/api/enrolment.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { checkLines } from '../../packages/core-records/src/people/contact-values.ts';
import { addContact } from '../../packages/core-records/src/people/contacts.ts';
import { installBrandVoiceType } from '../../packages/core-records/src/voice/brand-voice-type.ts';
import { addClient, freshSubject, grantTo, type Member } from '../commands/fixture.ts';
import { openUploads } from '../support/file-scans.ts';
import { addressFor, as, c, codeOf, linkIn, send, useInvitationWorld, w } from './c39-t-world.ts';

export { addressFor, as, c, codeOf, send, w };
export { noDatabase } from './c39-t-world.ts';

/** A client of the world, its record sharing its id, and one contact on it. */
export interface Placed {
  readonly business: string;
  readonly clientId: string;
  readonly personId: string;
  readonly address: string;
}

/** A client; its client record, sharing its id, is made with it (the clients trigger). */
export async function newClient(business: string = w.alpha): Promise<string> {
  const clientId = randomUUID();
  await addClient(w.db.app, business, clientId, business === w.bravo ? c.bravoAdmin : c.admin);
  return clientId;
}

/** A contact on the client's card with `address` (none when null); answers its person id. */
export async function newContact(
  business: string,
  clientId: string,
  address: string | null = addressFor('contact'),
): Promise<string> {
  const by = business === w.bravo ? c.bravoAdmin : c.admin;
  const sent: Record<string, unknown> = { name: 'Casey Contact' };
  if (address !== null) sent['email'] = address;
  const checked = checkLines(sent, true);
  if (!checked.ok) throw new Error(`contact lines refused: ${checked.refusal.code}`);
  const done = await w.db.app.withBusiness(
    business,
    async (tx) =>
      await addContact(tx, {
        clientId,
        actorId: by.actorId,
        byAgent: false,
        lines: checked.lines,
        main: false,
      }),
  );
  if (!done.ok) throw new Error(`contact refused: ${done.refusal.code}`);
  return done.personId;
}

/** A client with one contact, in `business`. */
export async function placed(business: string = w.alpha): Promise<Placed> {
  const clientId = await newClient(business);
  const address = addressFor('contact');
  const personId = await newContact(business, clientId, address);
  return { business, clientId, personId, address };
}

/** `access:share` at one client, for a member of alpha. */
export async function shareAt(who: Member, clientId: string): Promise<void> {
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, who, 'share', { kind: 'party', id: clientId }, false, 'access');
  });
}

/** The person who acts for the client's business: alpha's administrator or bravo's. */
export const ownerOf = (business: string): Member =>
  business === w.bravo ? c.bravoAdmin : c.admin;

/** `client_login.invite` as `who`. */
export async function inviteLogin(
  who: Member,
  at: Pick<Placed, 'clientId' | 'personId'>,
): Promise<CommandResult> {
  return await as(who, 'client_login.invite', {
    clientId: at.clientId,
    contactRecordId: at.personId,
  });
}

/** Invite as the business's owner, send, and the token the mail carried. */
export async function invitedLogin(
  at: Placed,
  who: Member = ownerOf(at.business),
): Promise<{ readonly invitationId: string; readonly token: string }> {
  const result = await inviteLogin(who, at);
  expect(codeOf(result), 'client_login.invite').toBe('applied');
  const invitationId = String((result as { recordId?: unknown }).recordId);
  expect(await send(invitationId, at.business)).toMatchObject({ ok: true });
  return { invitationId, token: linkIn(w.provider.outbox.at(-1)?.body).token };
}

/** The enrolment route, mounted as `composeApi` mounts it, once the world's database is up. */
let enrolment: Hono | undefined;

/** `POST /api/enrol` with `token`: the status and the body, as the page reads them. */
export async function enrol(
  token: string,
): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
  if (enrolment === undefined) {
    enrolment = new Hono();
    mountEnrolment(enrolment, w.db.app);
  }
  const answer = await enrolment.fetch(
    new Request('http://api.test/api/enrol', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    }),
  );
  return { status: answer.status, body: (await answer.json()) as Record<string, unknown> };
}

/** The signed-in client login an accepted invitation made, as the envelope sees its caller. */
export async function signedIn(invitationId: string, business: string): Promise<Member> {
  const [row] = await w.db.admin.execute<{ subject: string; person_id: string; actor_id: string }>(
    `select l.subject, pl.person_id, a.id as actor_id
       from login_provisions p
       join logins l on l.business_id = p.business_id and l.id = p.login_id
       join person_logins pl on pl.business_id = l.business_id and pl.login_id = l.id
       join actors a on a.business_id = pl.business_id and a.person_id = pl.person_id
        and a.kind = 'person'
      where p.invitation_id = $1 and p.business_id = $2`,
    [invitationId, business],
  );
  if (row === undefined) throw new Error('no login was made for that invitation');
  return { personId: row.person_id, actorId: row.actor_id, presented: freshSubject(row.subject) };
}

/** One command as the client login, in its business. */
export async function asLogin(
  login: Member,
  business: string,
  command: string,
  body: Readonly<Record<string, unknown>> = {},
): Promise<CommandResult> {
  return await executeCommand(w.db.app, business, login.presented, 'api', {
    command,
    operationId: randomUUID(),
    ...body,
  } as never);
}

/** One command as a person in `business`, through the person envelope. */
export async function asIn(
  who: Member,
  business: string,
  command: string,
  body: Readonly<Record<string, unknown>> = {},
): Promise<CommandResult> {
  return await asLogin(who, business, command, body);
}

/** One read as a person (or a client login) in `business`; a refusal or the read's answer. */
export async function readAs(
  who: Member,
  business: string,
  read: string,
  body: Readonly<Record<string, unknown>> = {},
): Promise<CommandResult> {
  return (await executeRead(w.db.app, business as never, who.presented, {
    read,
    ...body,
  } as never)) as unknown as CommandResult;
}

/** Every live grant a person holds, as `collection:action@scope`, sorted. */
export async function grantsOf(personId: string): Promise<readonly string[]> {
  const rows = await w.db.admin.execute<{ g: string }>(
    `select g.collection || ':' || g.action || '@' || g.scope_kind || ':' ||
            coalesce(g.scope_id::text, '-') as g
       from grants g
       left join actors a on a.business_id = g.business_id and a.id = g.subject_id
      where g.revoked_at is null
        and ((g.subject_kind = 'person' and g.subject_id = $1)
          or (g.subject_kind = 'actor' and a.person_id = $1))
      order by 1`,
    [personId],
  );
  return rows.map((row) => row.g);
}

/**
 * The world for a client-login file: the invitation world, and the brand voice type in both
 * businesses, so a seated login can answer, and uploads on; clients are made by each case.
 */
export function useClientLoginWorld(options: { readonly auth?: boolean } = {}): void {
  useInvitationWorld(options);
  beforeAll(async () => {
    await openUploads(w.db.admin);
    for (const business of [w.alpha, w.bravo]) {
      // oxlint-disable-next-line no-await-in-loop -- two businesses, in order
      await w.db.app.withBusiness(business, async (tx) => await installBrandVoiceType(tx));
    }
  });
}
