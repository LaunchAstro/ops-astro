// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Cloud recovery mail preserves single-use tokens, session revocation, release gates and authenticator refusal.
/* eslint-disable max-lines-per-function -- ordered recovery scenarios keep actions beside their assertions */
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  recordFactorEnrolled,
  recordFactorVerified,
} from '../../packages/core-records/src/index.ts';
import { sessionRefusal } from '../../packages/core-records/src/identity/session-refusal.ts';
import { setPasswordByToken } from '../../packages/core-commands/src/index.ts';
import { requestPasswordReset } from '../../packages/core-custody/src/password-reset-request.ts';
import { preparePasswordResets } from '../../packages/core-custody/src/broker-reset-link.ts';
import { dispatchMailJob } from '../../packages/core-custody/src/mail-dispatch.ts';
import { claimMailJob } from '../../packages/core-custody/src/mail-store.ts';
import { runCloudMail } from '../../packages/core-custody/src/mail-run.ts';
import { clientAccepted, made, teamAccepted, type Accepted } from './first-password-world.ts';
import {
  cipher,
  cloud,
  identity,
  liveLease,
  noDatabase,
  sender,
  stagedMail,
  transport,
  useCloudMailWorld,
  w,
} from './cloud-mail-world.ts';

useCloudMailWorld();
beforeEach(async () => {
  if (noDatabase) return;
  // Retire the previous scenario's unprepared request, including its off-mode case.
  await w.db.admin.execute(
    'update password_reset_requests set handled_at = clock_timestamp() where handled_at is null',
  );
});
async function factor(login: Accepted): Promise<void> {
  await w.db.app.withBusiness(login.business, async (tx) => {
    const id = randomUUID();
    const saved = await recordFactorEnrolled(tx, {
      personId: login.personId,
      provider: 'supabase',
      providerFactorId: id,
      subject: login.subject,
    });
    await recordFactorVerified(tx, {
      personId: login.personId,
      factorId: saved.id,
      subject: login.subject,
    });
  });
}
async function queued() {
  const login = await teamAccepted();
  await made(login);
  await requestPasswordReset(w.db.app, [w.alpha, w.bravo], login.address);
  const lease = await liveLease();
  const timing = {
    broker: w.broker,
    mail: stagedMail(lease),
    preferences: {
      mock: true as const,
      choice: async () => await Promise.resolve('daily_batch' as const),
    },
  };
  await Promise.all([
    preparePasswordResets(cloud.database, w.alpha, cloud.worker, timing),
    preparePasswordResets(cloud.database, w.alpha, cloud.worker, timing),
  ]);
  const jobs = await w.db.admin.execute<{ n: number }>(
    'select count(*)::int as n from ops.mail_jobs where kind = $1',
    ['reset'],
  );
  expect(jobs[0]?.n).toBe(1);
  const job = await claimMailJob(cloud.database, w.alpha, lease, Date.now() + 3000);
  if (job === undefined) throw new Error('No reset mail queued');
  return { login, lease, job };
}

describe.skipIf(noDatabase)('password recovery through cloud mail', () => {
  it('mails one link to the login owner, spends it once and ends existing sessions', async () => {
    const { login, lease, job } = await queued();
    const { provider, heard } = transport();
    await dispatchMailJob(
      cloud.database,
      w.alpha,
      lease,
      job,
      { cipher, identity, provider, ownerTestTo: 'owner@example.test' },
      sender,
      Date.now() + 5000,
    );
    expect(heard).toHaveLength(1);
    const message = JSON.parse(heard[0]!) as { to: string[]; text: string };
    expect(message.to).toEqual([login.address]);
    const token = /\/password\/#([\w-]{43})/u.exec(message.text)?.[1];
    expect(typeof token).toBe('string');
    if (token === undefined) throw new Error('No reset link in fake mail');
    const oldSession = {
      provider: 'supabase',
      subject: login.subject,
      sessionId: randomUUID(),
      assurance: {
        level: 'aal1' as const,
        factorAt: null,
        methods: ['password'],
        signedInAt: Math.floor(Date.now() / 1000) - 60,
      },
    };
    expect(
      await w.db.app.withBusiness(
        w.alpha,
        async (tx) => await sessionRefusal(tx, oldSession, true),
      ),
    ).toBeNull();
    let sets = 0;
    const dependencies = {
      dispatchPassword: async () => {
        sets++;
        return await Promise.resolve('set' as const);
      },
    };
    const results = await Promise.all(
      [1, 2].map(
        async () =>
          await setPasswordByToken(w.db.app, [w.alpha, w.bravo], dependencies, {
            token,
            password: 'made up password for recovery',
          }),
      ),
    );
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(sets).toBe(1);
    expect(
      await w.db.app.withBusiness(
        w.alpha,
        async (tx) => await sessionRefusal(tx, oldSession, true),
      ),
    ).toBe('AUTH_SESSION_EXPIRED');
    const windows = await w.db.admin.execute<{ settled: boolean }>(
      `select settled_at is not null as settled from ops.subject_resets where subject_digest = encode(sha256($1::bytea),'hex')`,
      [login.subject],
    );
    expect(windows).toEqual([{ settled: true }]);
  });
  it('queues a released teammate reset behind an unreleased client without consuming the limit', async () => {
    const client = await clientAccepted();
    await made(client);
    const team = await teamAccepted();
    await made(team);
    await requestPasswordReset(w.db.app, [w.alpha], client.address);
    await requestPasswordReset(w.db.app, [w.alpha], team.address);
    await w.db.admin.execute(
      "update password_reset_requests set requested_at = clock_timestamp() - interval '5 minutes' where login_id = $1",
      [client.login],
    );
    const lease = await liveLease();
    await w.db.admin.execute("update ops.mail_control set release_classes = '{staff}'");
    const timing = {
      broker: w.broker,
      mail: { ...stagedMail(lease), recipientClasses: ['staff'] },
      preferences: {
        mock: true as const,
        choice: async () => await Promise.resolve('daily_batch' as const),
      },
    };
    await preparePasswordResets(cloud.database, w.alpha, cloud.worker, timing, undefined, 1);
    expect(
      await w.db.admin.execute("select source_id from ops.mail_jobs where kind = 'reset'"),
    ).toEqual([{ source_id: team.login }]);
    expect(
      await w.db.admin.execute(
        'select token_id, handled_at from password_reset_requests where login_id = $1',
        [client.login],
      ),
    ).toEqual([{ token_id: null, handled_at: null }]);
  });
  it('leaves mail off and never prepares or sends while the release gate is off', async () => {
    const login = await teamAccepted();
    await made(login);
    await requestPasswordReset(w.db.app, [w.alpha, w.bravo], login.address);
    const { provider, heard } = transport();
    await runCloudMail({
      database: cloud.database,
      businesses: [w.alpha],
      cipher,
      identity,
      provider,
      ownerTestTo: 'owner@example.test',
    });
    expect(heard).toEqual([]);
    expect(await w.db.admin.execute('select id from ops.mail_jobs')).toEqual([]);
  });
  it('sends no reset for an authenticator login and keeps the same public outcome', async () => {
    const login = await teamAccepted();
    await made(login);
    await factor(login);
    expect(await requestPasswordReset(w.db.app, [w.alpha, w.bravo], login.address)).toBeUndefined();
    expect(
      await w.db.admin.execute('select login_id from password_reset_requests where login_id = $1', [
        login.login,
      ]),
    ).toEqual([]);
  });
  it('rechecks an authenticator added after the request before dispatch', async () => {
    const { login, lease, job } = await queued();
    await factor(login);
    const { provider, heard } = transport();
    await dispatchMailJob(
      cloud.database,
      w.alpha,
      lease,
      job,
      { cipher, identity, provider, ownerTestTo: 'owner@example.test' },
      sender,
      Date.now() + 5000,
    );
    expect(heard).toEqual([]);
    expect(
      await w.db.admin.execute('select state from ops.mail_jobs where id = $1', [job.id]),
    ).toEqual([{ state: 'cancelled' }]);
  });
});
