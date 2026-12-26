// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import {
  lockAccess,
  lockLoginFactors,
  loginHasVerifiedFactor,
  type Database,
} from '../../packages/core-records/src/index.ts';
import {
  settleAccessEndings,
  releaseEndedAddresses,
  settleFactorResets,
  settleLoginProvisions,
  type LoginProvider,
} from '../../packages/core-commands/src/login-jobs.ts';
import type {
  LoginPasswordSet,
  PasswordHeard,
} from '../../packages/core-custody/src/broker-login-password.ts';
import {
  ADMIN_REFUSED,
  ADMIN_UNAVAILABLE,
  type AuthAdminAnswer,
  type AuthAdminRequest,
} from './protocol.ts';

export interface AuthAdminDependencies {
  readonly database: Database;
  readonly provider: LoginProvider;
  readonly setPassword: (
    subject: string,
    password: string,
    deadlineAt: number,
    heard?: PasswordHeard,
  ) => Promise<LoginPasswordSet>;
}

/** Recorded jobs retain their existing claim, retry and settlement rules at the key holder. */
export async function runAuthAdmin(
  deps: AuthAdminDependencies,
  request: AuthAdminRequest,
): Promise<AuthAdminAnswer> {
  if (request.job === 'password') return await setPassword(deps, request);
  const { database, provider } = deps;
  const { business, id } = request;
  if (request.job === 'provision') {
    await settleLoginProvisions(database, business, provider, { only: [id] });
    return await database.withBusiness(business, async (tx) => {
      const [row] = await tx.query<{ state: string }>(
        'select state from public.login_provisions where business_id = $1 and id = $2',
        [business, id],
      );
      return row?.state === 'done'
        ? { ok: true, value: 'made' }
        : row?.state === 'held'
          ? { ok: true, value: 'taken' }
          : ADMIN_UNAVAILABLE;
    });
  }
  if (request.job === 'factor') {
    await settleFactorResets(database, business, provider, { only: [id] });
    return await database.withBusiness(business, async (tx) => {
      const [row] = await tx.query<{ done: boolean }>(
        'select done_at is not null as done from public.factor_resets where business_id = $1 and id = $2',
        [business, id],
      );
      return row?.done === true ? { ok: true, value: 'done' } : ADMIN_UNAVAILABLE;
    });
  }
  return await ban(deps, business, id);
}

async function ban(
  { database, provider }: AuthAdminDependencies,
  business: string,
  id: string,
): Promise<AuthAdminAnswer> {
  const sharedElsewhere = async (subject: string) =>
    await database.withBusiness(business, async (tx) => {
      const [row] = await tx.query<{ live: boolean }>(
        `select public.factor_login_live_elsewhere(l.id) as live from public.logins l
        where l.business_id = $1 and l.subject = $2 and l.provider = 'supabase'`,
        [business, subject],
      );
      return row?.live !== false;
    });
  await settleAccessEndings(database, business, provider, {
    only: [id],
    sharedElsewhere,
  });
  const [ending] = await database.withBusiness(
    business,
    async (tx) =>
      await tx.query<{ login_id: string; done: boolean }>(
        'select login_id, sessions_ended_at is not null and login_deactivated_at is not null as done from public.access_endings where business_id = $1 and id = $2',
        [business, id],
      ),
  );
  if (ending?.done !== true) return ADMIN_UNAVAILABLE;
  const release = await releaseEndedAddresses(database, business, provider, {
    only: [ending.login_id],
  });
  return release.owed === 0 ? { ok: true, value: 'done' } : ADMIN_UNAVAILABLE;
}

type PasswordRequest = Extract<AuthAdminRequest, { job: 'password' }>;

/** Claim commits before the external effect. A crash or lost answer consumes this attempt. */
async function claim(database: Database, request: PasswordRequest): Promise<string | undefined> {
  return await database.withBusiness(request.business, async (tx) => {
    const [row] = await tx.query<{ subject: string }>(
      `update public.password_reset_tokens t set dispatch_claimed_at = clock_timestamp()
         from public.logins l, ops.subject_resets w
        where t.business_id = $1 and t.id = $2 and t.token_hash = $3
          and t.spent_at is not null and t.spent_at > clock_timestamp() - interval '1 minute'
          and t.dispatch_claimed_at is null and t.dispatch_window = w.id
          and w.settled_at is null and w.open_until > clock_timestamp() + interval '15 seconds'
          and l.business_id = t.business_id and l.id = t.login_id
          and l.provider = 'supabase'
          and w.subject_digest = encode(sha256(convert_to(l.subject, 'UTF8')), 'hex')
        returning l.subject`,
      [request.business, request.id, createHash('sha256').update(request.token).digest('hex')],
    );
    return row?.subject;
  });
}

async function setPassword(
  deps: AuthAdminDependencies,
  request: PasswordRequest,
): Promise<AuthAdminAnswer> {
  const subject = await claim(deps.database, request);
  if (subject === undefined) return ADMIN_REFUSED;
  // Hold the access and factor locks through the bounded provider answer. The API has already
  // committed its spend; this transaction owns a separate connection and never calls back to it.
  return await deps.database.withBusiness(request.business, async (tx) => {
    await lockAccess(tx, 'shared');
    await lockLoginFactors(tx, subject);
    await tx.query(
      `select w.id from ops.subject_resets w join public.password_reset_tokens t
         on t.dispatch_window = w.id where t.business_id = $1 and t.id = $2 for share of w`,
      [request.business, request.id],
    );
    // Read the database's remaining time against a host timestamp taken before the query.
    const at = Date.now();
    const [live] = await tx.query<{ live: boolean; left_ms: number }>(
      `select (extract(epoch from least(w.open_until, t.spent_at + interval '1 minute')
                - clock_timestamp()) * 1000)::float8 as left_ms,
              t.spent_at > clock_timestamp() - interval '1 minute'
              and w.settled_at is null and w.open_until > clock_timestamp() + interval '15 seconds'
              and not exists (select 1 from public.access_endings e
                               where e.business_id = t.business_id and e.login_id = t.login_id) as live
         from public.password_reset_tokens t join ops.subject_resets w on w.id = t.dispatch_window
        where t.business_id = $1 and t.id = $2`,
      [request.business, request.id],
    );
    if (live?.live !== true || (await loginHasVerifiedFactor(tx, subject))) return ADMIN_REFUSED;
    const heard: PasswordHeard = {};
    const result = await deps.setPassword(
      subject,
      request.password,
      Math.floor(at + live.left_ms),
      heard,
    );
    return result === 'set'
      ? heard.providerAt === undefined
        ? { ok: true, value: 'done' }
        : { ok: true, value: 'done', at: heard.providerAt.toISOString() }
      : result === 'refused'
        ? { ok: false, code: 'PASSWORD_REFUSED' }
        : ADMIN_UNAVAILABLE;
  });
}
