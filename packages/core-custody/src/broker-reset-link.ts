// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  lockAccess,
  lockLoginFactors,
  type Database,
  type BusinessId,
  type TenantQuery,
} from '../../core-records/src/index.ts';
import type { ModelOperation } from '../../core-connectors/src/index.ts';
import { reserveFresh, sendRoute } from './broker-email-route.ts';
import { roomFor } from './email-class.ts';
import type { MailSettings } from './broker-email.ts';
import type { PassTiming } from './email-worker.ts';
import { activeWorker } from './worker-standing.ts';
import { recordAttempt } from './password-link-rows.ts';
import { resetLoginsAt, resetLoginAdmitted } from './password-reset-login.ts';

interface RequestRow {
  readonly login_id: string;
  readonly subject: string;
  readonly address: string;
}

async function stageReset(
  tx: TenantQuery,
  request: RequestRow,
  worker: string,
  operation: ModelOperation,
  mail: MailSettings,
): Promise<boolean> {
  await lockAccess(tx, 'shared');
  await lockLoginFactors(tx, request.subject);
  await tx.query(
    'select login_id from public.password_reset_requests where business_id = $1 and login_id = $2 for update',
    [tx.businessId, request.login_id],
  );
  const [pending] = await tx.query<{ address: string }>(
    `select address from public.password_reset_requests
    where business_id = $1 and login_id = $2 and token_id is null and handled_at is null
      and requested_at > clock_timestamp() - interval '30 minutes'`,
    [tx.businessId, request.login_id],
  );
  if (pending === undefined || mail.outbox === undefined) return false;
  const logins = await resetLoginsAt(tx, pending.address);
  const login = logins[0];
  if (
    logins.length !== 1 ||
    login?.id !== request.login_id ||
    !(await resetLoginAdmitted(tx, login))
  ) {
    await tx.query(
      'update public.password_reset_requests set handled_at = clock_timestamp() where business_id = $1 and login_id = $2',
      [tx.businessId, request.login_id],
    );
    return false;
  }
  if (!(await activeWorker(tx, worker)) || !(await roomFor(tx, operation)())) return false;
  const { token, tokenId } = await mintReset(tx, login.id);
  await mail.outbox.stage(tx, {
    source: { kind: 'reset', sourceId: login.id, tokenId },
    to: login.address,
    address: new URL(`/password/#${token}`, mail.appOrigin).href,
  });
  return true;
}

async function mintReset(
  tx: TenantQuery,
  loginId: string,
): Promise<{ token: string; tokenId: string }> {
  const token = randomBytes(32).toString('base64url');
  const tokenId = randomUUID();
  await tx.query(
    `update public.password_reset_tokens set spent_at = clock_timestamp()
    where business_id = $1 and login_id = $2 and link_id is null and spent_at is null`,
    [tx.businessId, loginId],
  );
  await tx.query(
    `insert into public.password_reset_tokens (business_id,id,login_id,token_hash,created_at,expires_at)
    select $1,$2,$3,$4,at,at + interval '30 minutes' from (select clock_timestamp() as at) stamp`,
    [tx.businessId, tokenId, loginId, createHash('sha256').update(token).digest('hex')],
  );
  await tx.query(
    'update public.password_reset_requests set token_id = $3, handled_at = clock_timestamp() where business_id = $1 and login_id = $2',
    [tx.businessId, loginId, tokenId],
  );
  await recordAttempt(tx, tokenId, { state: 'asked' });
  return { token, tokenId };
}

/** Reserve through the cloud outbox only. The worker owns delivery, retry and the release gate. */
export async function preparePasswordResets(
  database: Database,
  business: BusinessId,
  worker: string,
  timing: PassTiming,
  stop?: AbortSignal,
  limit = 5,
): Promise<void> {
  const first = typeof timing === 'function' ? await timing() : timing;
  const rows = await database.withBusiness(
    business,
    async (tx) =>
      await tx.query<RequestRow>(
        `select r.login_id, l.subject, r.address from public.password_reset_requests r
      join public.logins l on l.business_id = r.business_id and l.id = r.login_id
      where r.business_id = $1 and r.token_id is null and r.handled_at is null and r.requested_at > clock_timestamp() - interval '30 minutes'
        and ($3::text[] is null or exists (
          select 1 from public.person_logins m
          where m.business_id = r.business_id and m.login_id = r.login_id and m.active
            and case when exists (
              select 1 from public.memberships staff
              where staff.business_id = m.business_id and staff.person_id = m.person_id
                and staff.active and staff.role_key in ('owner', 'admin', 'member')
            ) then 'staff' else 'client' end = any($3)))
      order by r.requested_at, r.login_id limit $2`,
        [business, limit, first.mail.recipientClasses ?? null],
      ),
  );
  for (const row of rows) {
    if (stop?.aborted === true) break;
    // oxlint-disable-next-line no-await-in-loop -- the sender report is fresh for each reservation
    const { broker, mail } = typeof timing === 'function' ? await timing() : timing;
    const route = sendRoute(broker, mail);
    if (typeof route === 'string' || mail.outbox === undefined) return;
    // oxlint-disable-next-line no-await-in-loop -- ordered, bounded reservations
    await reserveFresh(
      database,
      business,
      mail.sender,
      async (tx) => await stageReset(tx, row, worker, route.operation, mail),
    );
  }
}
