// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, randomUUID } from 'node:crypto';
import { emailText } from '../../core-connectors/src/index.ts';
import { isStaff, type TenantQuery } from '../../core-records/src/index.ts';
import { resetMailDetails } from './password-reset-login.ts';
import type { MailCipher } from './mail-payload.ts';
import { recoveryMailDetails } from './owner-recovery-mail-rows.ts';

export type MailSource =
  | {
      readonly kind: 'invitation' | 'password' | 'reset';
      readonly sourceId: string;
      readonly tokenId: string;
    }
  | {
      readonly kind: 'recovery';
      readonly sourceId: string;
      readonly tokenId: string;
      readonly at: Date;
    }
  | { readonly kind: 'inbox'; readonly itemIds: readonly string[] };

/** Supplied only after the existing broker has reserved the authorised act, inside its transaction. */
export interface MailDraft {
  readonly source: MailSource;
  readonly to: string;
  readonly address: string;
}

export interface MailOutbox {
  stage(tx: TenantQuery, draft: MailDraft): Promise<void>;
}

export interface MailIdentity {
  readonly from: string;
  readonly replyTo: string;
  readonly appOrigin: string;
}

export const mailAddressDigest = (address: string): string =>
  createHash('sha256').update(address.trim().toLowerCase()).digest('hex');

/** Told to the named owner after the recovery login took their second step off (#4075). */
const RECOVERY_TEXT = (link: string, at: Date): string =>
  `Your second sign-in step was taken off with the recovery login at ${at.toISOString().slice(0, 16).replace('T', ' ')} UTC. Until you set up a new one, your password alone opens your account, so please do it now:\n\n${link}\n\nIf this was not you, change your password at once, make a new recovery password and tell your team.\n\nOps Astro · Agency Astro`;

/** Only the app's fixed link template, from the approved identity, ever enters the queue. */
export function cloudMailPayload(identity: MailIdentity, draft: MailDraft): string {
  const link = new URL(draft.address);
  const allowedPath =
    draft.source.kind === 'invitation'
      ? /^\/enrol\/$/u
      : draft.source.kind === 'password' || draft.source.kind === 'reset'
        ? /^\/password\/$/u
        : draft.source.kind === 'recovery'
          ? /^\/settings$/u
          : /^\/inbox(?:\/[a-f0-9-]{36})?$/u;
  if (
    link.origin !== identity.appOrigin ||
    !allowedPath.test(link.pathname) ||
    link.search !== '' ||
    link.username !== '' ||
    link.password !== '' ||
    !/^[^\s@<>]+@[^\s@<>]+$/u.test(draft.to)
  ) {
    throw new Error('Mail draft is invalid.');
  }
  const linked = draft.source.kind !== 'inbox' && draft.source.kind !== 'recovery';
  if (linked && !/^#[A-Za-z0-9_-]{43}$/u.test(link.hash)) {
    throw new Error('Mail link is invalid.');
  }
  if (!linked && link.hash !== '') throw new Error('Mail link is invalid.');
  return JSON.stringify({
    from: `Ops Astro <${identity.from}>`,
    to: [draft.to],
    reply_to: identity.replyTo,
    subject:
      draft.source.kind === 'reset'
        ? 'Reset your Ops Astro password'
        : draft.source.kind === 'recovery'
          ? 'Your Ops Astro second sign-in step was taken off'
          : 'Ops Astro: something is waiting for you',
    text:
      draft.source.kind === 'reset'
        ? `Reset your password using this link. It works once and expires after 30 minutes. If you did not request this, you can ignore this email.\n\n${link.href}\n\nOps Astro · Agency Astro`
        : draft.source.kind === 'recovery'
          ? RECOVERY_TEXT(link.href, draft.source.at)
          : `${emailText(link.href)}\n\nOps Astro · Agency Astro`,
  });
}

export class MailQueueStopped extends Error {
  constructor() {
    super('Mail queue admission is stopped.');
  }
}

async function sourceDetails(
  tx: TenantQuery,
  source: MailSource,
): Promise<{ expires: Date; recipientClass: 'staff' | 'client' }> {
  if (source.kind === 'inbox') {
    const rows = await tx.query<{ recipient: string }>(
      `select recipient_person_id as recipient from public.inbox_items
        where business_id = $1 and id = any($2::uuid[]) order by id`,
      [tx.businessId, source.itemIds],
    );
    if (
      rows.length !== source.itemIds.length ||
      rows.length === 0 ||
      rows.length > 100 ||
      !rows.every((row) => row.recipient === rows[0]?.recipient)
    )
      throw new MailQueueStopped();
    return {
      expires: new Date(Date.now() + 7 * 86_400_000),
      recipientClass: (await isStaff(tx, rows[0]?.recipient ?? '')) ? 'staff' : 'client',
    };
  }
  if (source.kind === 'reset') {
    const details = await resetMailDetails(tx, source.sourceId, source.tokenId);
    if (details === undefined) throw new MailQueueStopped();
    return details;
  }
  if (source.kind === 'recovery') {
    const owed = await recoveryMailDetails(tx, source.sourceId, source.tokenId);
    if (owed === undefined) throw new MailQueueStopped();
    return { expires: owed.expires, recipientClass: 'staff' };
  }
  const query =
    source.kind === 'invitation'
      ? `select t.expires_at as expires, i.client_id is not null as client from public.enrolment_tokens t
         join public.invitations i on i.business_id = t.business_id and i.id = t.invitation_id
        where t.business_id = $1 and t.id = $2 and i.id = $3`
      : `select t.expires_at as expires, i.client_id is not null as client from public.password_reset_tokens t
         join public.first_password_links f on f.business_id = t.business_id and f.id = t.link_id
         join public.login_provisions p on p.business_id = f.business_id and p.id = f.provision_id
         join public.invitations i on i.business_id = p.business_id and i.id = p.invitation_id
        where t.business_id = $1 and t.id = $2 and f.id = $3`;
  const [row] = await tx.query<{ expires: Date; client: boolean }>(query, [
    tx.businessId,
    source.tokenId,
    source.sourceId,
  ]);
  if (row === undefined) throw new MailQueueStopped();
  return { expires: row.expires, recipientClass: row.client ? 'client' : 'staff' };
}

/** Staging and the token/asked observation commit together, or neither does. */
export function createMailOutbox(options: {
  readonly cipher: MailCipher;
  readonly identity: MailIdentity;
  readonly workerActorId: string;
  readonly leaseId: string;
  readonly deadline: number;
  readonly staged: () => void;
}): MailOutbox {
  return {
    stage: async (tx, draft) => {
      const source = draft.source;
      const details = await sourceDetails(tx, source);
      const [control] = await tx.query<{ allowed: boolean }>(
        `select mode = 'live' and $1 = any(release_classes) and lease_id = $2
         and lease_until > clock_timestamp() as allowed from ops.mail_control where singleton for share`,
        [details.recipientClass, options.leaseId],
      );
      if (control?.allowed !== true || Date.now() >= options.deadline) throw new MailQueueStopped();
      const id = source.kind === 'inbox' ? randomUUID() : source.tokenId;
      const sealed = options.cipher.seal(
        { businessId: tx.businessId, jobId: id },
        cloudMailPayload(options.identity, draft),
      );
      await tx.query(
        `insert into ops.mail_jobs (business_id, id, kind, source_id, token_id, item_ids,
         worker_actor_id, recipient_class, address_digest, payload_digest, ciphertext, expires_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          tx.businessId,
          id,
          source.kind,
          source.kind === 'inbox' ? null : source.sourceId,
          source.kind === 'inbox' ? null : source.tokenId,
          source.kind === 'inbox' ? source.itemIds : [],
          options.workerActorId,
          details.recipientClass,
          mailAddressDigest(draft.to),
          sealed.digest,
          sealed.ciphertext,
          details.expires,
        ],
      );
      options.staged();
    },
  };
}
