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
  type BusinessId,
  type Database,
  type TenantQuery,
} from '../../core-records/src/index.ts';
import type { ModelOperation } from '../../core-connectors/src/index.ts';
import { admittedBy } from './broker-admission.ts';
import { observed, reserveFresh, sendRoute, type Routed } from './broker-email-route.ts';
import type { MailSettings } from './broker-email.ts';
import type { Broker } from './broker-types.ts';
import {
  lapsed,
  NOTHING_SENT,
  readClocks,
  roomFor,
  type DeliverRefusal,
  type Reading,
} from './email-class.ts';
import { isLoopbackMock } from './email-mock-custody.ts';
import type { DeliveryPass, PassTiming } from './email-worker.ts';
import { GATE_LETS_SEND } from './invitation-rows.ts';
import { activeWorker } from './worker-standing.ts';

/** Where the link lands: the password page, with the token in its fragment, never sent to a server. */
export const PASSWORD_PATH = '/password/';

/** How many tokens one link may be minted, each after a mail that provably never left. */
export const PASSWORD_LINK_TOKENS_MOST = 5;

/** A run of base64url as long as a token: evidence holding one may hold a live link. */
const TOKEN_SHAPED = /[\w-]{43}/u;

/** Failures that prove nothing went, a send not admitted for its login included. */
const UNSENT: readonly string[] = [...NOTHING_SENT, 'not_live'];

/**
 * True of a link aliased `f` that may still be mailed: no access ending names its login (done,
 * reopened or skipped alike), its mapping is active, and the gate lets its invitation's mail go.
 */
const LIVE = `not exists (select 1 from public.access_endings e
                     where e.business_id = f.business_id and e.login_id = f.login_id)
  and exists (select 1 from public.person_logins pl
               where pl.business_id = f.business_id and pl.login_id = f.login_id and pl.active)
  and exists (select 1 from public.login_provisions p
                join public.invitations i on i.business_id = p.business_id and i.id = p.invitation_id
               where p.business_id = f.business_id and p.id = f.provision_id and ${GATE_LETS_SEND})`;

/**
 * True of a link aliased `f` none of whose tokens may have been mailed, with room for one more:
 * each token's last observation is a failure in `$2`. A token with none counts as maybe sent.
 */
const OWED = `(select count(*) from public.password_reset_tokens t
               where t.business_id = f.business_id and t.link_id = f.id) < $3
  and not exists (
    select 1 from public.password_reset_tokens t
     where t.business_id = f.business_id and t.link_id = f.id
       and coalesce((select a.state = 'failed' and a.evidence = any($2::text[])
                       from public.first_password_link_attempts a
                      where a.business_id = t.business_id and a.token_id = t.id
                      order by a.observed_seq desc limit 1), false) is not true)`;

export type PasswordLinkRefusal =
  DeliverRefusal | 'LINK_NOT_OWED' | 'EMAIL_AT_CEILING' | 'WORKER_REQUIRED';

export type PasswordLinkResult =
  | { readonly ok: true; readonly attemptId: string }
  | { readonly ok: false; readonly code: PasswordLinkRefusal }
  | { readonly ok: false; readonly code: 'EMAIL_FAILED'; readonly attemptId: string };

interface Asked {
  readonly linkId: string;
  readonly tokenId: string;
  readonly to: string;
  readonly token: string;
  readonly reserved: Reading;
}

/** One observation, stamped when it is written, as an invitation's are. */
async function recordAttempt(
  tx: TenantQuery,
  tokenId: string,
  seen: { readonly state: string; readonly evidence?: string | null },
): Promise<string> {
  const [row] = await tx.query<{ id: string }>(
    `insert into public.first_password_link_attempts
       (business_id, id, token_id, state, evidence, observed_at)
     values ($1, gen_random_uuid(), $2, $3, $4, clock_timestamp()) returning id`,
    [tx.businessId, tokenId, seen.state, seen.evidence ?? null],
  );
  return row?.id ?? '';
}

/** Step 1: under the link's provision's lock, every check, then the earlier tokens spent and one minted. */
async function ask(
  tx: TenantQuery,
  linkId: string,
  operation: ModelOperation,
  workerActorId: string,
): Promise<Asked | PasswordLinkRefusal> {
  if (!isUuid(linkId)) return 'LINK_NOT_OWED';
  const [link] = await tx.query<{ login_id: string; address: string }>(
    `select f.login_id, i.address
       from public.first_password_links f
       join public.login_provisions p on p.business_id = f.business_id and p.id = f.provision_id
       join public.invitations i on i.business_id = p.business_id and i.id = p.invitation_id
      where f.business_id = $1 and f.id = $2
        for update of p`,
    [tx.businessId, linkId],
  );
  if (link === undefined) return 'LINK_NOT_OWED';
  // Judged once the lock is held, never from a read before the wait.
  const [owed] = await tx.query<{ owed: boolean }>(
    `select ${LIVE} and ${OWED} as owed from public.first_password_links f
      where f.business_id = $1 and f.id = $4`,
    [tx.businessId, UNSENT, PASSWORD_LINK_TOKENS_MOST, linkId],
  );
  if (owed?.owed !== true) return 'LINK_NOT_OWED';
  if (!(await roomFor(tx, operation)())) return 'EMAIL_AT_CEILING';
  if (!(await activeWorker(tx, workerActorId))) return 'WORKER_REQUIRED';
  await tx.query(
    `update public.password_reset_tokens set spent_at = now()
      where business_id = $1 and link_id = $2 and spent_at is null`,
    [tx.businessId, linkId],
  );
  const token = randomBytes(32).toString('base64url');
  const [minted] = await tx.query<{ id: string }>(
    `insert into public.password_reset_tokens
       (business_id, id, login_id, token_hash, expires_at, link_id)
     values ($1, gen_random_uuid(), $2, $3, now() + interval '72 hours', $4) returning id`,
    [tx.businessId, link.login_id, createHash('sha256').update(token).digest('hex'), linkId],
  );
  const reserved = readClocks();
  const tokenId = minted?.id ?? '';
  await recordAttempt(tx, tokenId, { state: 'asked' });
  return { linkId, tokenId, to: link.address, token, reserved };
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
      const [row] = await tx.query<{ live: boolean }>(
        `select ${LIVE} as live from public.first_password_links f
          where f.business_id = $1 and f.id = $2`,
        [businessId, asked.linkId],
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
  const asked = await reserveFresh(
    database,
    businessId,
    mail.sender,
    async (tx) => await ask(tx, linkId, found.operation, workerActorId),
  );
  if (typeof asked === 'string') return { ok: false, code: asked };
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
): Promise<DeliveryPass> {
  const owed = await database.withBusiness(businessId, async (tx) =>
    (await activeWorker(tx, workerActorId))
      ? (
          await tx.query<{ readonly id: string }>(
            `select f.id from public.first_password_links f
              where f.business_id = $1 and ${LIVE} and ${OWED}
              order by f.created_at, f.id`,
            [tx.businessId, UNSENT, PASSWORD_LINK_TOKENS_MOST],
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
