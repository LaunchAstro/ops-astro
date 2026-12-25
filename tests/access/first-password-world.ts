// SPDX-License-Identifier: AGPL-3.0-only
//
// The world the first-password cases share: the client-login world (two
// businesses, the fake mail provider, custody and the broker over it, the
// cast), and the steps between an accepted invitation and a person who can
// sign in. A team or client login is accepted on the enrolment route; the
// endings loop's provisioning pass makes it at a stand-in provider; the mail
// unit's pass, as the business's worker, mails the link that sets its first
// password.

import { createHash, randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import {
  settleLoginProvisions,
  type LoginProvider,
  type ProviderAnswer,
} from '../../packages/core-commands/src/index.ts';
import {
  deliverOwedPasswordLinks,
  type DeliveryPass,
  type EmailTiming,
} from '../../packages/core-custody/src/index.ts';
import type { Database } from '../../packages/core-records/src/index.ts';
import { linkIn, MAIL } from './c39-t-world.ts';
import { addressFor, as, c, codeOf, enrol, invitedLogin, placed, send, w } from './c39-c-world.ts';
import { one } from './enrolment-accept-world.ts';
import { asOwner } from '../support/as-owner.ts';

export { MAIL };

const unused = async (): Promise<ProviderAnswer<void>> =>
  await Promise.resolve({ ok: false, fault: 'unreachable' });

/** A stand-in provider whose make answers `answer` for every login, and the subjects it was asked for. */
export function maker(answer: 'made' | 'taken' = 'made'): {
  readonly asked: string[];
  readonly provider: LoginProvider;
} {
  const asked: string[] = [];
  const provider: LoginProvider = {
    endSessions: unused,
    deactivate: unused,
    createUser: async (subject) => {
      asked.push(subject);
      return await Promise.resolve({ ok: true, value: answer });
    },
  };
  return { asked, provider };
}

/** One accepted invitation's login: its provision, login, subject, person and address. */
export interface Accepted {
  readonly business: string;
  readonly provision: string;
  readonly login: string;
  readonly subject: string;
  readonly personId: string;
  readonly address: string;
  /** The client, for a client's login. */
  readonly clientId?: string;
}

async function acceptedBy(invitationId: string, address: string, business: string) {
  const row = await one<{ id: string; login_id: string; subject: string; person_id: string }>(
    `select p.id, p.login_id, l.subject, pl.person_id
       from login_provisions p
       join logins l on l.business_id = p.business_id and l.id = p.login_id
       join person_logins pl on pl.business_id = l.business_id and pl.login_id = l.id
      where p.invitation_id = $1`,
    [invitationId],
  );
  return {
    business,
    provision: row.id,
    login: row.login_id,
    subject: row.subject,
    personId: row.person_id,
    address,
  };
}

/** A teammate invited by alpha's administrator, sent, and accepted on the enrolment route. */
export async function teamAccepted(): Promise<Accepted> {
  const address = addressFor('teammate');
  const created = await as(c.admin, 'invitation.create', {
    name: 'Tess Teammate',
    email: address,
    role: 'member',
  });
  expect(codeOf(created)).toBe('applied');
  const invitationId = String((created as { recordId?: unknown }).recordId);
  expect(await send(invitationId)).toMatchObject({ ok: true });
  const { token } = linkIn(w.provider.outbox.at(-1)?.body);
  expect((await enrol(token)).status).toBe(200);
  return await acceptedBy(invitationId, address, w.alpha);
}

/** A client's contact given a login by alpha's administrator, sent, and accepted. */
export async function clientAccepted(): Promise<Accepted> {
  const at = await placed();
  const { invitationId, token } = await invitedLogin(at);
  expect(await enrol(token)).toMatchObject({ status: 200, body: { for: 'client' } });
  return { ...(await acceptedBy(invitationId, at.address, at.business)), clientId: at.clientId };
}

/** The endings loop's provisioning pass over one provision, at `provider`. */
export async function made(
  accepted: Accepted,
  provider: LoginProvider = maker().provider,
  claimSeconds?: number,
): Promise<void> {
  await settleLoginProvisions(w.db.app, accepted.business, provider, {
    only: [accepted.provision],
    ...(claimSeconds === undefined ? {} : { claimSeconds }),
  });
}

/** How many first-password links a provision owes or has owed. */
export const linksOf = async (accepted: Accepted): Promise<number> =>
  (
    await one<{ n: number }>(
      'select count(*)::int as n from first_password_links where provision_id = $1',
      [accepted.provision],
    )
  ).n;

/** The first-password tokens minted for a login: each one's life in hours, and whether spent. */
export const tokensOf = async (
  accepted: Accepted,
): Promise<readonly { hours: number; spent: boolean; hash: string }[]> =>
  (
    await w.db.admin.execute<{ hours: number; spent: boolean; hash: string }>(
      `select extract(epoch from expires_at - created_at)::int / 3600 as hours,
              spent_at is not null as spent, token_hash as hash
         from password_reset_tokens where login_id = $1 and link_id is not null
        order by created_at`,
      [accepted.login],
    )
  ).map((row) => ({ hours: row.hours, spent: row.spent, hash: row.hash }));

/** The states the attempts on a login's links went through, in order. */
export const attemptsOf = async (accepted: Accepted): Promise<readonly string[]> =>
  (
    await w.db.admin.execute<{ state: string }>(
      `select a.state from first_password_link_attempts a
         join password_reset_tokens t on t.business_id = a.business_id and t.id = a.token_id
        where t.login_id = $1 order by a.observed_seq`,
      [accepted.login],
    )
  ).map((row) => row.state);

/** A worker actor of `business`, as the mail unit runs as. */
export async function workerOf(business: string = w.alpha): Promise<string> {
  const id = randomUUID();
  await w.db.app.withBusiness(business, async (tx) => {
    await asOwner(
      tx,
      `insert into public.actors (business_id, id, kind, person_id, active, deactivated_at)
       values ($1, $2, 'worker', null, true, null)`,
      [tx.businessId, id],
    );
  });
  return id;
}

export const timing = (): EmailTiming => ({
  broker: w.broker,
  mail: MAIL,
  preferences: { mock: true, choice: async () => await Promise.resolve('daily_batch') },
});

/** The mail unit's first-password pass over `business`, as `worker`, on `database`. */
export async function pass(
  worker: string,
  business: string = w.alpha,
  database: Database = w.db.app,
): Promise<DeliveryPass> {
  return await deliverOwedPasswordLinks(database, business, worker, timing());
}

/** Every message the provider received for `address` since `from`. */
export const heardFor = (address: string, from: number): readonly string[] =>
  w.provider.received
    .slice(from)
    .map((message) => message.body)
    .filter((body) => body.includes(address));

/** The link a first-password mail carries, and its token. */
export function mailedLinkIn(body: string | undefined): { link: string; token: string } {
  const text = String((JSON.parse(body ?? '{}') as Record<string, unknown>)['text']);
  const link = /https:\/\/\S+/u.exec(text)?.[0] ?? '';
  const prefix = `${MAIL.appOrigin}/password/#`;
  return { link, token: link.startsWith(prefix) ? link.slice(prefix.length) : '' };
}

export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
