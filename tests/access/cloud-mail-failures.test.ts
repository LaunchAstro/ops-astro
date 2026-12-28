// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Cloud mail expires retained payloads while off, fences stale leases and reclaimed dispatch generations, closes the one owner test after uncertainty, and reconciles early and duplicate receipts without undoing a bounce.
/* eslint-disable max-lines-per-function -- each database scenario keeps its ordered actions and assertions together */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { connect } from '../../packages/core-records/src/index.ts';
import { sendOwedInvitation } from '../../packages/core-custody/src/broker-invitation.ts';
import {
  acquireMailPass,
  claimMailJob,
  type MailPassLease,
} from '../../packages/core-custody/src/mail-store.ts';
import {
  dispatchMailJob,
  type MailDispatchSettings,
  type MailTransport,
} from '../../packages/core-custody/src/mail-dispatch.ts';
import { runCloudMail } from '../../packages/core-custody/src/mail-run.ts';
import {
  rememberMailEvent,
  reconcileMailEvents,
} from '../../packages/core-custody/src/mail-events.ts';
import { prepareOwnerMailTest } from '../../scripts/ops/cloud-mail-control.ts';
import { c, invite } from './c39-t-world.ts';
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
const settings = (provider: MailTransport): MailDispatchSettings => ({
  cipher,
  identity,
  provider,
  ownerTestTo: 'owner@example.test',
});

async function stageInvitation(lease: MailPassLease): Promise<void> {
  const id = await invite(c.admin);
  expect(
    await sendOwedInvitation(
      cloud.database,
      w.alpha,
      cloud.worker,
      id,
      w.broker,
      stagedMail(lease),
    ),
  ).toMatchObject({ code: 'EMAIL_QUEUED' });
}

async function claim(lease: MailPassLease) {
  const job = await claimMailJob(cloud.database, w.alpha, lease, Date.now() + 3000);
  if (job === undefined) throw new Error('Missing test mail job.');
  return job;
}

async function tick(provider: MailTransport): Promise<void> {
  await runCloudMail({
    ...settings(provider),
    database: cloud.database,
    businesses: [w.alpha],
    pace: async () => {},
  });
}

describe.skipIf(noDatabase)('cloud mail failure boundaries', () => {
  it.each([
    ['expired unsent', "expires_at = now() - interval '1 second'", 'cancelled', false],
    ['23-hour uncertain', "uncertain_since = now() - interval '23 hours 1 second'", 'held', false],
    [
      '23-hour crashed',
      "state = 'dispatching', first_possible_at = now() - interval '23 hours 1 second'",
      'held',
      false,
    ],
    ['22-hour uncertain', "uncertain_since = now() - interval '22 hours'", 'pending', true],
  ] as const)(
    'retains only retryable ciphertext while off: %s',
    async (_name, change, state, retained) => {
      const lease = await liveLease();
      await stageInvitation(lease);
      // These fixed test cases move the persisted clock evidence; no sleeps or host clock mocks.
      await w.db.admin.execute(`update ops.mail_jobs set ${change}`);
      await w.db.admin.execute("update ops.mail_control set mode = 'off'");
      const { provider, heard } = transport();
      await tick(provider);
      expect(heard).toEqual([]);
      expect(
        await w.db.admin.execute(
          'select state, ciphertext is not null as retained, needs_attention from ops.mail_jobs',
        ),
      ).toEqual([{ state, retained, needs_attention: !retained }]);
    },
  );

  it('a reclaimed generation fences the crashed claimant before any provider call', async () => {
    const lease = await liveLease();
    await stageInvitation(lease);
    const stale = await claim(lease);
    await w.db.admin.execute("update ops.mail_jobs set next_at = now() - interval '1 second'");
    const current = await claim(lease);
    expect(current.id).toBe(stale.id);
    expect(current.generation).toBe(stale.generation + 1);
    expect(current.uncertain_since).toEqual(stale.first_possible_at);
    const { provider, heard } = transport();
    await dispatchMailJob(
      cloud.database,
      w.alpha,
      lease,
      stale,
      settings(provider),
      sender,
      Date.now() + 5000,
    );
    expect(heard).toEqual([]);
    expect(await w.db.admin.execute('select state, generation from ops.mail_jobs')).toEqual([
      { state: 'dispatching', generation: current.generation },
    ]);
    await dispatchMailJob(
      cloud.database,
      w.alpha,
      lease,
      current,
      settings(provider),
      sender,
      Date.now() + 5000,
    );
    expect(heard).toHaveLength(1);
    expect(await w.db.admin.execute('select state, ciphertext from ops.mail_jobs')).toEqual([
      { state: 'accepted', ciphertext: null },
    ]);
  });

  it.each(['expired', 'replaced'] as const)(
    'a %s lease cannot hand bytes to the provider',
    async (kind) => {
      const lease = await liveLease();
      await stageInvitation(lease);
      const job = await claim(lease);
      if (kind === 'expired') {
        await w.db.admin.execute(
          "update ops.mail_control set lease_until = now() - interval '1 second'",
        );
      } else {
        await w.db.admin.execute('update ops.mail_control set lease_id = $1', [randomUUID()]);
      }
      const { provider, heard } = transport();
      await dispatchMailJob(
        cloud.database,
        w.alpha,
        lease,
        job,
        settings(provider),
        sender,
        Date.now() + 5000,
      );
      expect(heard).toEqual([]);
      expect(
        await w.db.admin.execute(
          'select state, ciphertext is not null as retained from ops.mail_jobs',
        ),
      ).toEqual([{ state: 'pending', retained: true }]);
    },
  );

  it('an uncertain owner test consumes its only intent and closes admission', async () => {
    const test = {
      businessId: w.alpha,
      workerActorId: cloud.worker,
      address: 'owner@example.test',
      identity,
      cipher,
      authorisation: 'made-up owner approval',
    };
    await prepareOwnerMailTest(w.db.admin, test);
    const heard: string[] = [];
    const provider: MailTransport = {
      sender: async () => await Promise.resolve(sender),
      send: async (payload) => {
        heard.push(payload);
        return await Promise.resolve({ kind: 'uncertain' });
      },
    };
    await tick(provider);
    await tick(provider);
    expect(heard).toHaveLength(1);
    expect(
      await w.db.admin.execute(
        'select mode, owner_test_job is not null as consumed from ops.mail_control',
      ),
    ).toEqual([{ mode: 'off', consumed: true }]);
    expect(
      await w.db.admin.execute('select state, ciphertext, needs_attention from ops.mail_jobs'),
    ).toEqual([{ state: 'held', ciphertext: null, needs_attention: true }]);
    await expect(prepareOwnerMailTest(w.db.admin, test)).rejects.toThrow('already reserved');
  });

  it('holds a claimed owner test after a crash without contacting the provider again', async () => {
    await prepareOwnerMailTest(w.db.admin, {
      businessId: w.alpha,
      workerActorId: cloud.worker,
      address: 'owner@example.test',
      identity,
      cipher,
      authorisation: 'made-up owner approval',
    });
    const lease = await acquireMailPass(cloud.database, w.alpha, Date.now() + 3000);
    if (lease === undefined) throw new Error('Missing owner test lease.');
    const crashed = await claim(lease);
    expect(crashed.state).toBe('dispatching');
    expect(crashed.first_possible_at).not.toBeNull();
    // The process vanished after its durable claim; there is no provider outcome to trust.
    await w.db.admin.execute("update ops.mail_jobs set next_at = now() - interval '1 second'");
    expect(await claimMailJob(cloud.database, w.alpha, lease, Date.now() + 3000)).toBeUndefined();
    const { provider, heard } = transport();
    await tick(provider);
    expect(heard).toEqual([]);
    expect(
      await w.db.admin.execute(
        'select state, ciphertext, needs_attention, attempts from ops.mail_jobs',
      ),
    ).toEqual([{ state: 'held', ciphertext: null, needs_attention: true, attempts: 1 }]);
    expect(
      await w.db.admin.execute(
        'select mode, owner_test_job is not null as consumed from ops.mail_control',
      ),
    ).toEqual([{ mode: 'off', consumed: true }]);
  });

  it('keeps an early receipt, ignores duplicate events and never restores a bounced message', async () => {
    const lease = await liveLease();
    await stageInvitation(lease);
    const job = await claim(lease);
    const messageId = randomUUID();
    const delivered = { id: randomUUID(), type: 'email.delivered' as const, messageId };
    const provider: MailTransport = {
      sender: async () => await Promise.resolve(sender),
      send: async () => {
        // A webhook request owns a separate connection while dispatch holds its job lock.
        const webhook = connect(w.db.restrictedUrl);
        try {
          await rememberMailEvent(webhook, w.alpha, delivered);
        } finally {
          await webhook.close();
        }
        return { kind: 'accepted', messageId };
      },
    };
    await dispatchMailJob(
      cloud.database,
      w.alpha,
      lease,
      job,
      settings(provider),
      sender,
      Date.now() + 5000,
    );
    await rememberMailEvent(cloud.database, w.alpha, delivered);
    expect(await w.db.admin.execute('select count(*)::int as n from ops.mail_events')).toEqual([
      { n: 1 },
    ]);
    await reconcileMailEvents(cloud.database, w.alpha, Date.now() + 3000);
    expect(await w.db.admin.execute('select state from ops.mail_jobs')).toEqual([
      { state: 'delivered' },
    ]);
    const bounced = { id: randomUUID(), type: 'email.bounced' as const, messageId };
    await rememberMailEvent(cloud.database, w.alpha, bounced);
    await reconcileMailEvents(cloud.database, w.alpha, Date.now() + 3000);
    await rememberMailEvent(cloud.database, w.alpha, { ...delivered, id: randomUUID() });
    await rememberMailEvent(cloud.database, w.alpha, bounced);
    await reconcileMailEvents(cloud.database, w.alpha, Date.now() + 3000);
    expect(
      await w.db.admin.execute('select state, ciphertext, needs_attention from ops.mail_jobs'),
    ).toEqual([{ state: 'bounced', ciphertext: null, needs_attention: true }]);
    expect(
      await w.db.admin.execute(
        "select count(*)::int as n from invitation_delivery_attempts where token_id = $1 and state = 'failed' and evidence = $2",
        [job.token_id, `bounced:${messageId}`],
      ),
    ).toEqual([{ n: 1 }]);
  });
});
