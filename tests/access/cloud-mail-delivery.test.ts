// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Cloud mail commits its encrypted retry with the authorised act, refuses API access and tenant crossover, preserves a retry's bytes, rechecks revocation, and grants only one owner test under concurrent ticks.
/* eslint-disable max-lines-per-function -- each database scenario keeps its ordered actions and assertions together */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sendOwedInvitation } from '../../packages/core-custody/src/broker-invitation.ts';
import { sendOwedPasswordLink } from '../../packages/core-custody/src/broker-password-link.ts';
import { claimMailJob } from '../../packages/core-custody/src/mail-store.ts';
import { dispatchMailJob } from '../../packages/core-custody/src/mail-dispatch.ts';
import { runCloudMail } from '../../packages/core-custody/src/mail-run.ts';
import {
  rememberMailEvent,
  reconcileMailEvents,
} from '../../packages/core-custody/src/mail-events.ts';
import { prepareOwnerMailTest } from '../../scripts/ops/cloud-mail-control.ts';
import { as, c, invite } from './c39-t-world.ts';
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
const settings = (provider: ReturnType<typeof transport>['provider']) => ({
  cipher,
  identity,
  provider,
  ownerTestTo: 'owner@example.test',
});

describe.skipIf(noDatabase)('durable cloud mail', () => {
  it('the API cannot read retained links or release mail; the mail login remains tenant scoped', async () => {
    await expect(
      w.db.app.withBusiness(w.alpha, async (tx) => await tx.query('select * from ops.mail_jobs')),
    ).rejects.toThrow();
    await expect(
      cloud.database.withBusiness(
        w.alpha,
        async (tx) => await tx.query("update ops.mail_control set mode = 'live'"),
      ),
    ).rejects.toThrow();
    const test = {
      businessId: w.alpha,
      workerActorId: cloud.worker,
      address: 'owner@example.test',
      identity,
      cipher,
      authorisation: 'made-up owner approval',
    };
    await prepareOwnerMailTest(w.db.admin, test);
    expect(
      await cloud.database.withBusiness(
        w.bravo,
        async (tx) => await tx.query('select id from ops.mail_jobs'),
      ),
    ).toEqual([]);
  });

  it('two ticks send the single owner intent once and never touch the normal invitation queue', async () => {
    await invite(c.admin);
    const test = {
      businessId: w.alpha,
      workerActorId: cloud.worker,
      address: 'owner@example.test',
      identity,
      cipher,
      authorisation: 'made-up owner approval',
    };
    const id = await prepareOwnerMailTest(w.db.admin, test);
    const { provider, heard } = transport();
    const run = async () =>
      await runCloudMail({
        ...settings(provider),
        database: cloud.database,
        businesses: [w.alpha],
        pace: async () => {},
      });
    await Promise.all([run(), run()]);
    await run();
    expect(heard.length).toBe(1);
    expect(JSON.parse(heard[0] ?? '{}')).toMatchObject({ to: [test.address] });
    expect(await w.db.admin.execute('select mode from ops.mail_control')).toEqual([
      { mode: 'off' },
    ]);
    const [job] = await w.db.admin.execute<{
      message_id: string;
      state: string;
      ciphertext: string | null;
    }>('select state, ciphertext, message_id from ops.mail_jobs where id = $1', [id]);
    expect(job).toMatchObject({ state: 'accepted', ciphertext: null });
    await expect(prepareOwnerMailTest(w.db.admin, test)).rejects.toThrow('already reserved');
    if (job === undefined) throw new Error('Missing owner job.');
    await rememberMailEvent(cloud.database, w.alpha, {
      id: randomUUID(),
      type: 'email.delivered',
      messageId: job.message_id,
    });
    await reconcileMailEvents(cloud.database, w.alpha, Date.now() + 3000);
    expect(await w.db.admin.execute('select state from ops.mail_jobs where id = $1', [id])).toEqual(
      [{ state: 'delivered' }],
    );
  });

  it('an invitation and its encrypted payload commit together, and a revoked one never dispatches', async () => {
    const lease = await liveLease();
    const id = await invite(c.admin);
    const mail = stagedMail(lease);
    await expect(
      sendOwedInvitation(cloud.database, w.alpha, cloud.worker, id, w.broker, {
        ...mail,
        outbox: {
          stage: async (tx, draft) => {
            await mail.outbox?.stage(tx, draft);
            throw new Error('crash before commit');
          },
        },
      }),
    ).rejects.toThrow('crash before commit');
    expect(
      await w.db.admin.execute('select id from enrolment_tokens where invitation_id = $1', [id]),
    ).toEqual([]);
    expect(await w.db.admin.execute('select id from ops.mail_jobs')).toEqual([]);
    expect(
      await sendOwedInvitation(cloud.database, w.alpha, cloud.worker, id, w.broker, mail),
    ).toMatchObject({ code: 'EMAIL_QUEUED' });
    const job = await claimMailJob(cloud.database, w.alpha, lease, Date.now() + 3000);
    if (job === undefined) throw new Error('Missing invitation job.');
    await as(c.admin, 'invitation.revoke', { invitationId: id });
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
    expect(await w.db.admin.execute('select state, ciphertext from ops.mail_jobs')).toEqual([
      { state: 'cancelled', ciphertext: null },
    ]);
  });

  it('retries a lost response with the same token and bytes, then records one accepted message', async () => {
    const lease = await liveLease();
    const id = await invite(c.admin);
    await sendOwedInvitation(
      cloud.database,
      w.alpha,
      cloud.worker,
      id,
      w.broker,
      stagedMail(lease),
    );
    const first = await claimMailJob(cloud.database, w.alpha, lease, Date.now() + 3000);
    if (first === undefined) throw new Error('Missing first attempt.');
    const heard: string[] = [];
    const provider = {
      sender: async () => await Promise.resolve(sender),
      send: async (payload: string) => {
        heard.push(payload);
        return await Promise.resolve(
          heard.length === 1
            ? { kind: 'uncertain' as const }
            : { kind: 'accepted' as const, messageId: 'one-message' },
        );
      },
    };
    await dispatchMailJob(
      cloud.database,
      w.alpha,
      lease,
      first,
      settings(provider),
      sender,
      Date.now() + 5000,
    );
    await w.db.admin.execute("update ops.mail_jobs set next_at = now() - interval '1 second'");
    const second = await claimMailJob(cloud.database, w.alpha, lease, Date.now() + 3000);
    if (second === undefined) throw new Error('Missing retry.');
    await dispatchMailJob(
      cloud.database,
      w.alpha,
      lease,
      second,
      settings(provider),
      sender,
      Date.now() + 5000,
    );
    expect(heard).toHaveLength(2);
    expect(heard[1]).toBe(heard[0]);
    expect(second.id).toBe(first.id);
    expect(await w.db.admin.execute('select state, ciphertext from ops.mail_jobs')).toEqual([
      { state: 'accepted', ciphertext: null },
    ]);
    expect(
      await w.db.admin.execute(
        'select count(*)::int as n from enrolment_tokens where invitation_id = $1',
        [id],
      ),
    ).toEqual([{ n: 1 }]);
  });

  it('queues a real first-password act, then sends it through the same durable boundary', async () => {
    const team = await teamAccepted();
    await made(team);
    const lease = await liveLease();
    const [link] = await w.db.admin.execute<{ id: string }>(
      'select id from first_password_links where provision_id = $1',
      [team.provision],
    );
    if (link === undefined) throw new Error('Missing password link.');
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
    if (job === undefined) throw new Error('Missing password job.');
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
    expect(heard).toHaveLength(1);
    expect(JSON.parse(heard[0] ?? '{}')).toMatchObject({ to: [team.address] });
    expect(heard[0]).toContain('/password/#');
  });
});
