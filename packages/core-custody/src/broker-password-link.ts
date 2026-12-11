// SPDX-License-Identifier: AGPL-3.0-only
//
// An invited login's first-password link, through the broker's catalogued
// `email.send` and custody only, as an invitation's is (`broker-invitation.ts`).
// The endings loop owes it once the login is made (`login-provision-settle.ts`);
// the mail unit's pass sends it, as system work under the business's worker.
//
// 1. Ask, in one transaction, under the provision's row lock (the app may not
//    update, so not lock, a link's row): the link still live (no access ending
//    names its login, its mapping active, the first-client gate open) and owed,
//    room under `email.send`'s ceiling, the worker active. Then the link's
//    earlier, provably unsent tokens are spent, a token is minted (32 random
//    bytes kept as their SHA-256 alone, for 72 hours) and `asked` recorded. A
//    refusal writes nothing.
// 2. Send through custody once admitted: a transaction holding the access lock
//    shared judges the link live again, and the fence, and stays open until
//    custody holds the request. An ending committed first sends nothing
//    (`failed`, `not_live`; past the fence, `expired`); one after it waits,
//    and the spend then refuses the link (`account-password.ts`).
// 3. Record what came back; an answer holding anything token-shaped is malformed.
//
// A link is owed while every token of it ended `failed` with proof nothing
// went: one that may have gone is never sent again, and a provably unsent one
// is replaced, up to `PASSWORD_LINK_TOKENS_MOST` tokens. The database keeps one
// unspent token per link. Nothing returned, logged or written holds a token.

import { createHash, randomBytes } from 'node:crypto';
import {
  isUuid,
  lockAccess,
  lockLoginFactors,
  type BusinessId,
  type Database,
  type TenantQuery,
} from '../../core-records/src/index.ts';
import type { ModelOperation } from '../../core-connectors/src/index.ts';
import { admittedBy } from './broker-admission.ts';
import { observed, reserveFresh, sendRoute, type Routed } from './broker-email-route.ts';
import type { MailSettings } from './broker-email.ts';
import type { Broker } from './broker-types.ts';
import { lapsed, readClocks, roomFor, type DeliverRefusal, type Reading } from './email-class.ts';
import { isLoopbackMock } from './email-mock-custody.ts';
import type { DeliveryPass, PassTiming } from './email-worker.ts';
import { LIVE, OWED, recordAttempt, UNSENT } from './password-link-rows.ts';
import { activeWorker } from './worker-standing.ts';

/** Where the link lands: the password page, with the token in its fragment, never sent to a server. */
export const PASSWORD_PATH = '/password/';

/** How many tokens one link may be minted, each after a mail that provably never left. */
export const PASSWORD_LINK_TOKENS_MOST = 5;

/** A run of base64url as long as a token: evidence holding one may hold a live link. */
const TOKEN_SHAPED = /[\w-]{43}/u;

export type PasswordLinkRefusal =
  DeliverRefusal | 'LINK_NOT_OWED' | 'EMAIL_AT_CEILING' | 'WORKER_REQUIRED';

export type PasswordLinkResult =
  | { readonly ok: true; readonly attemptId: string }
  | { readonly ok: false; readonly code: PasswordLinkRefusal }
  | { readonly ok: false; readonly code: 'EMAIL_FAILED'; readonly attemptId: string };

interface Asked {
  readonly subject: string;
  readonly linkId: string;
  readonly tokenId: string;
  readonly to: string;
  readonly token: string;
  readonly reserved: Reading;
}

/** Step 1: under the link's provision's lock, every check, then the earlier tokens spent and one minted. */
async function ask(
  tx: TenantQuery,
  linkId: string,
  operation: ModelOperation,
  workerActorId: string,
): Promise<Asked | PasswordLinkRefusal> {
  if (!isUuid(linkId)) return 'LINK_NOT_OWED';
  const [link] = await tx.query<{
    login_id: string;
    subject: string;
    address: string;
    generation: number;
  }>(
    `select f.login_id, l.subject, i.address, f.generation
       from public.first_password_links f
       join public.logins l on l.business_id = f.business_id and l.id = f.login_id
       join public.login_provisions p on p.business_id = f.business_id and p.id = f.provision_id
       join public.invitations i on i.business_id = p.business_id and i.id = p.invitation_id
      where f.business_id = $1 and f.id = $2
        for update of p`,
    [tx.businessId, linkId],
  );
  if (link === undefined) return 'LINK_NOT_OWED';
  // The login's lock, which a password set holds through its spend: a set waited on is read
  // below, and one after this waits until the token is minted, then spends it too.
  await lockLoginFactors(tx, link.subject);
  // Judged once the locks are held, never from a read before the wait.
  const [owed] = await tx.query<{ owed: boolean; generation: number }>(
    `select ${LIVE} and ${OWED} as owed, f.generation from public.first_password_links f
      where f.business_id = $1 and f.id = $4`,
    [tx.businessId, UNSENT, PASSWORD_LINK_TOKENS_MOST, linkId],
  );
  if (owed?.owed !== true) return 'LINK_NOT_OWED';
  if (!(await roomFor(tx, operation)())) return 'EMAIL_AT_CEILING';
  if (!(await activeWorker(tx, workerActorId))) return 'WORKER_REQUIRED';
  const { token, tokenId } = await mint(tx, linkId, link.login_id, owed.generation);
  const reserved = readClocks();
  await recordAttempt(tx, tokenId, { state: 'asked' });
  return { linkId, tokenId, to: link.address, token, reserved, subject: link.subject };
}

async function mint(
  tx: TenantQuery,
  linkId: string,
  loginId: string,
  generation: number,
): Promise<{ token: string; tokenId: string }> {
  await tx.query(
    `update public.password_reset_tokens set spent_at = now()
      where business_id = $1 and link_id = $2 and spent_at is null`,
    [tx.businessId, linkId],
  );
  const token = randomBytes(32).toString('base64url');
  const [minted] = await tx.query<{ id: string }>(
    `insert into public.password_reset_tokens
       (business_id, id, login_id, token_hash, expires_at, link_id, link_generation)
     values ($1, gen_random_uuid(), $2, $3, now() + interval '72 hours', $4, $5) returning id`,
    [tx.businessId, loginId, createHash('sha256').update(token).digest('hex'), linkId, generation],
  );
  return { token, tokenId: minted?.id ?? '' };
}

/** Why a mail was not admitted, once custody asked. */
interface Withheld {
  why?: 'not_live' | 'expired';
}

/** Custody's admission: the link live again, and the fence, under the access lock shared. */
function admittedWhileLive(
  database: Database,
  businessId: BusinessId,
  asked: Asked,
  withheld: Withheld,
) {
  return admittedBy(
    async (work) => await database.withBusiness(businessId, work),
    async (tx) => {
      // An ending holds this lock exclusive: one committed before it is read here, and one
      // after it waits until custody holds the request.
      await lockAccess(tx, 'shared');
      await lockLoginFactors(tx, asked.subject);
      const [row] = await tx.query<{ live: boolean }>(
        `select ${LIVE} and exists (select 1 from public.password_reset_tokens t
          where t.business_id = f.business_id and t.link_id = f.id and t.id = $3
            and t.link_generation = f.generation and t.spent_at is null
            and t.expires_at > clock_timestamp()) as live from public.first_password_links f
          where f.business_id = $1 and f.id = $2`,
        [businessId, asked.linkId, asked.tokenId],
      );
      if (row?.live !== true) withheld.why = 'not_live';
      else if (lapsed(asked.reserved)) withheld.why = 'expired';
      return withheld.why === undefined;
    },
  );
}

/** Steps 2 and 3: the message through custody once admitted, and what came back. */
async function deliver(
  database: Database,
  businessId: BusinessId,
  broker: Broker,
  { operation, route, adapter }: Routed,
  sent: { readonly mail: MailSettings; readonly asked: Asked },
): Promise<PasswordLinkResult> {
  const { mail, asked } = sent;
  const link = new URL(`${PASSWORD_PATH}#${asked.token}`, mail.appOrigin).href;
  const built = adapter.build({ to: asked.to, from: mail.from, address: link });
  const withheld: Withheld = {};
  const admit = admittedWhileLive(database, businessId, asked, withheld);
  const outcome = await broker.custody.dispatch(
    route.credentialRef,
    {
      destination: operation.destination,
      path: built.path,
      method: built.method,
      body: built.body,
      timeoutMs: operation.timeoutMs,
      maxResponseBytes: operation.maxResponseBytes,
    },
    undefined,
    admit,
  );
  const read =
    withheld.why === undefined
      ? observed(outcome, operation, isLoopbackMock(broker.custody) ? 'mock' : 'provider')
      : ({ state: 'failed', evidence: withheld.why } as const);
  const seen = TOKEN_SHAPED.test(read.evidence)
    ? ({ state: 'failed', evidence: 'malformed' } as const)
    : read;
  const attemptId = await database.withBusiness(
    businessId,
    async (tx) => await recordAttempt(tx, asked.tokenId, seen),
  );
  return seen.state === 'accepted'
    ? { ok: true, attemptId }
    : { ok: false, code: 'EMAIL_FAILED', attemptId };
}

/** Mail one owed link, as the business's worker, through the broker only. */
export async function sendOwedPasswordLink(
  database: Database,
  businessId: BusinessId,
  workerActorId: string,
  linkId: string,
  broker: Broker,
  mail: MailSettings,
): Promise<PasswordLinkResult> {
  const found = sendRoute(broker, mail);
  if (typeof found === 'string') return { ok: false, code: found };
  const asked = await reserveFresh(database, businessId, mail.sender, async (tx) => {
    const reserved = await ask(tx, linkId, found.operation, workerActorId);
    if (typeof reserved !== 'string' && mail.outbox !== undefined) {
      await mail.outbox.stage(tx, {
        source: { kind: 'password', sourceId: reserved.linkId, tokenId: reserved.tokenId },
        to: reserved.to,
        address: new URL(`${PASSWORD_PATH}#${reserved.token}`, mail.appOrigin).href,
      });
    }
    return reserved;
  });
  if (typeof asked === 'string') return { ok: false, code: asked };
  if (mail.outbox !== undefined) return { ok: false, code: 'EMAIL_QUEUED' };
  return await deliver(database, businessId, broker, found, { mail, asked });
}

/**
 * One pass of owed first-password links over one business, as its worker; how many emails the
 * provider accepted. The choice here only says whom to try: every check is the send's own.
 */
export async function deliverOwedPasswordLinks(
  database: Database,
  businessId: BusinessId,
  workerActorId: string,
  timing: PassTiming,
  stop?: AbortSignal,
  limit: number | null = null,
): Promise<DeliveryPass> {
  const first = typeof timing === 'function' ? await timing() : timing;
  const owed = await database.withBusiness(businessId, async (tx) =>
    (await activeWorker(tx, workerActorId))
      ? (
          await tx.query<{ readonly id: string }>(
            `select f.id from public.first_password_links f
              where f.business_id = $1 and ${LIVE} and ${OWED}
                and ($5::text[] is null or exists (select 1 from public.login_provisions p
                  join public.invitations i on i.business_id = p.business_id and i.id = p.invitation_id
                  where p.business_id = f.business_id and p.id = f.provision_id
                    and case when i.client_id is null then 'staff' else 'client' end = any($5)))
              order by f.created_at, f.id limit $4`,
            [
              tx.businessId,
              UNSENT,
              PASSWORD_LINK_TOKENS_MOST,
              limit,
              first.mail.recipientClasses ?? null,
            ],
          )
        ).map((row) => row.id)
      : undefined,
  );
  if (owed === undefined) return { ok: false, code: 'WORKER_REQUIRED' };
  let emails = 0;
  for (const linkId of owed) {
    if (stop?.aborted === true) break;
    // oxlint-disable-next-line no-await-in-loop -- the timing as it stands for this send
    const { broker, mail } = typeof timing === 'function' ? await timing() : timing;
    // oxlint-disable-next-line no-await-in-loop -- one send at a time
    const sent = await sendOwedPasswordLink(
      database,
      businessId,
      workerActorId,
      linkId,
      broker,
      mail,
    );
    if (!sent.ok && sent.code === 'WORKER_REQUIRED') return { ok: false, code: 'WORKER_REQUIRED' };
    if (sent.ok) emails += 1;
    // At the ceiling, or a sender check gone stale: the next pass carries on.
    else if (sent.code === 'EMAIL_AT_CEILING' || sent.code === 'SENDER_NOT_VERIFIED') break;
  }
  return { ok: true, emails };
}
