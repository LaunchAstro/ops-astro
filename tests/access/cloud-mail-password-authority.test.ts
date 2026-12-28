// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Queued first-password mail rechecks owner renewal, exact token generation, successful setup completion and token spending before dispatch; each invalidated job is cancelled with no provider call and no retained payload.
/* eslint-disable max-lines-per-function -- each authority transition keeps its evidence and dispatch assertion together */
import { describe, expect, it } from 'vitest';
import { stampFirstPassword } from '../../packages/core-commands/src/commands/account-password-dispatch.ts';
import { sendOwedPasswordLink } from '../../packages/core-custody/src/broker-password-link.ts';
import type { MailJob } from '../../packages/core-custody/src/mail-authority.ts';
import { claimMailJob, type MailPassLease } from '../../packages/core-custody/src/mail-store.ts';
import { dispatchMailJob } from '../../packages/core-custody/src/mail-dispatch.ts';
import { as, c, codeOf } from './c39-c-world.ts';
import { made, teamAccepted } from './first-password-world.ts';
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

async function queuedPassword(): Promise<{
  job: MailJob;
  lease: MailPassLease;
  invitation: string;
}> {
  const team = await teamAccepted();
  await made(team);
  const lease = await liveLease();
  const [link] = await w.db.admin.execute<{ id: string; invitation_id: string }>(
    `select f.id, p.invitation_id from first_password_links f
     join login_provisions p on p.business_id = f.business_id and p.id = f.provision_id
     where f.provision_id = $1`,
    [team.provision],
  );
  if (link === undefined) throw new Error('Missing test password link.');
  expect(
    await sendOwedPasswordLink(
      cloud.database,
      w.alpha,
      cloud.worker,
      link.id,
      w.broker,
      stagedMail(lease),
    ),
  ).toMatchObject({ code: 'EMAIL_QUEUED' });
  const job = await claimMailJob(cloud.database, w.alpha, lease, Date.now() + 3000);
  if (job === undefined) throw new Error('Missing test password mail.');
  return { job, lease, invitation: link.invitation_id };
}

async function expectCancelled(job: MailJob, lease: MailPassLease): Promise<void> {
  const { provider, heard } = transport();
  await dispatchMailJob(
    cloud.database,
    w.alpha,
    lease,
    job,
    {
      cipher,
      identity,
      provider,
      ownerTestTo: 'owner@example.test',
    },
    sender,
    Date.now() + 5000,
  );
  expect(heard).toEqual([]);
  expect(
    await w.db.admin.execute('select state, ciphertext from ops.mail_jobs where id = $1', [job.id]),
  ).toEqual([{ state: 'cancelled', ciphertext: null }]);
}

describe.skipIf(noDatabase)('queued first-password mail authority', () => {
  it.each([false, true])(
    'owner renewal with a historical unspent token=%s cancels the older mail',
    async (historicalUnspent) => {
      const { job, lease, invitation } = await queuedPassword();
      // Advance only the fixture's observation past renewal's uncertain-send fence.
      await w.db.admin.execute(
        `update first_password_link_attempts set observed_at = observed_at - interval '2 minutes'
       where token_id = $1`,
        [job.token_id],
      );
      expect(codeOf(await as(c.admin, 'invitation.resend', { invitationId: invitation }))).toBe(
        'applied',
      );
      expect(
        await w.db.admin.execute(
          `select f.generation = t.link_generation + 1 as renewed, t.spent_at is not null as spent
       from first_password_links f join password_reset_tokens t
       on t.business_id = f.business_id and t.link_id = f.id where t.id = $1`,
          [job.token_id],
        ),
      ).toEqual([{ renewed: true, spent: true }]);
      if (historicalUnspent) {
        // Independent generation fence: persisted older generations must stay unusable even if
        // historical token state says unspent. Normal renewal above correctly spends the token.
        await w.db.admin.execute('update password_reset_tokens set spent_at = null where id = $1', [
          job.token_id,
        ]);
      }
      await expectCancelled(job, lease);
    },
  );

  it('successful setup settlement stops old queued mail even when its token remains unspent', async () => {
    const { job, lease } = await queuedPassword();
    if (job.token_id === null) throw new Error('Missing test token.');
    // Exercise the real successful-settlement helper separately from the spend fence.
    await w.db.app.withBusiness(w.alpha, async (tx) => await stampFirstPassword(tx, job.token_id!));
    expect(
      await w.db.admin.execute(
        `select f.completed_at is not null as completed, t.spent_at is null as unspent
       from first_password_links f join password_reset_tokens t
       on t.business_id = f.business_id and t.link_id = f.id where t.id = $1`,
        [job.token_id],
      ),
    ).toEqual([{ completed: true, unspent: true }]);
    await expectCancelled(job, lease);
  });

  it('a spent token stops queued mail before successful completion has been recorded', async () => {
    const { job, lease } = await queuedPassword();
    await w.db.app.withBusiness(w.alpha, async (tx) => {
      await tx.query(
        'update password_reset_tokens set spent_at = clock_timestamp() where business_id = $1 and id = $2',
        [w.alpha, job.token_id],
      );
    });
    expect(
      await w.db.admin.execute(
        `select f.completed_at is null as incomplete, t.spent_at is not null as spent
       from first_password_links f join password_reset_tokens t
       on t.business_id = f.business_id and t.link_id = f.id where t.id = $1`,
        [job.token_id],
      ),
    ).toEqual([{ incomplete: true, spent: true }]);
    await expectCancelled(job, lease);
  });
});
