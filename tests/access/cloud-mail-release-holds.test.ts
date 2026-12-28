// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Mail that waited while delivery was off never goes without the owner's choice, of any kind and beside a pass that starts at the release; with it each goes once, and a lapsed or revoked invitation goes in neither.
/* eslint-disable max-lines-per-function -- each case keeps what waited, the release and what was heard together */
//
// Mail that waited while delivery was off (#3890). Without the owner's choice not one of it goes,
// of any kind, on the first pass or a later one, even beside a worker that starts at the moment
// of the release; new mail goes as usual. With the choice each goes once. A link that ran out or
// was taken back goes in neither.

import { beforeAll, describe, expect, it } from 'vitest';
import { requestPasswordReset } from '../../packages/core-custody/src/password-reset-request.ts';
import { cloudMailStatus } from '../../scripts/ops/cloud-mail-status.ts';
import { pauseCloudMail } from '../../scripts/ops/cloud-mail-control.ts';
import { WITHHELD } from '../../scripts/ops/cloud-mail-waiting.ts';
import { attemptsOf, itemFor } from '../broker/email-world.ts';
import { insertMembership } from '../identity/fixture.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { addressFor, as, c, codeOf, invite } from './c39-t-world.ts';
import { inviteLogin, placed } from './c39-c-world.ts';
import { made, teamAccepted } from './first-password-world.ts';
import { noDatabase, transport, w } from './cloud-mail-world.ts';
import {
  anotherAdmin,
  control,
  hostedAdmin,
  pass,
  release,
  scheduleOn,
  tick,
  to,
  useReleaseWorld,
  waits,
} from './cloud-mail-release-world.ts';

useReleaseWorld();

beforeAll(async () => {
  if (noDatabase) return;
  // The world's recipient has no team membership, so the worker's rule calls them a client.
  await w.db.app.withBusiness(w.alpha, async (tx) => await insertMembership(tx, w.person));
});

/** A notice raised ten days ago. */
async function oldNotice(reason: 'decision' | 'mention'): Promise<string> {
  const id = await itemFor(w.task, reason);
  await w.db.admin.execute(
    "update public.inbox_items set raised_at = now() - interval '10 days' where id = $1",
    [id],
  );
  return id;
}

/** A staff invitation nobody was mailed about, its seven days over. */
async function lapsedInvitation(): Promise<void> {
  await w.db.admin.execute(
    "update invitations set expires_at = now() - interval '1 minute' where id = $1",
    [await invite(c.admin)],
  );
}

/** One of every kind for staff: an invitation, a first-password link, a reset and two notices. */
async function oneOfEach(): Promise<{ invitation: string; address: string; notices: string[] }> {
  const address = addressFor('waited');
  const invitation = await invite(c.admin, address);
  await made(await teamAccepted());
  const forgot = await teamAccepted();
  await made(forgot);
  // Their first password is set, so only the reset waits for them.
  await w.db.admin.execute(
    'update first_password_links set completed_at = now() where provision_id = $1',
    [forgot.provision],
  );
  await requestPasswordReset(w.db.app, [w.alpha], forgot.address);
  const notices = [await oldNotice('decision'), await oldNotice('mention')];
  return { invitation, address, notices };
}

const EACH = {
  invitation: '1/0',
  password: '1/0',
  reset: '1/0',
  notice_at_once: '1/0',
  notice_daily: '1/0',
};

describe.skipIf(noDatabase)('mail that waited, without the choice', () => {
  it('not one goes, of any kind, now or after a later release', async () => {
    const waited = await oneOfEach();
    expect(await waits('staff')).toEqual(EACH);
    const { provider, heard } = transport();
    const done = await release('staff');
    expect(done.status, done.printed).toBe(0);
    for (const kind of Object.keys(EACH)) expect(done.printed).toContain(`${kind}: 1 waiting`);
    await tick(provider);
    await tick(provider);
    expect(to(heard)).toEqual([]);
    expect(await waits('staff')).toEqual({});
    await pauseCloudMail(w.db.admin);
    await scheduleOn();
    expect((await release('staff')).status).toBe(0);
    await tick(provider);
    expect(to(heard)).toEqual([]);
    expect(
      await w.db.admin.execute("select id from ops.mail_jobs where kind <> 'owner_test'"),
    ).toEqual([]);
    // Each notice keeps the reason nobody was told by email.
    for (const notice of waited.notices) {
      // oxlint-disable-next-line no-await-in-loop -- two reads
      expect(await attemptsOf(notice)).toEqual([{ state: 'failed', evidence: WITHHELD }]);
    }
  });

  it('new mail goes as usual, one for a held invitation sent again', async () => {
    const waited = await oneOfEach();
    expect((await release('staff')).status).toBe(0);
    const again = await as(c.admin, 'invitation.resend', { invitationId: waited.invitation });
    expect(codeOf(again)).toBe('applied');
    const fresh = await itemFor(w.task, 'decision');
    const { provider, heard } = transport();
    await tick(provider);
    await tick(provider);
    expect(to(heard)).toEqual([waited.address, w.canary].toSorted());
    expect((await attemptsOf(fresh)).at(-1)).toMatchObject({ state: 'accepted' });
  });

  it('a link mailed before a pause still works after a release held a later act back', async () => {
    const address = addressFor('mailed');
    expect((await release('staff')).status).toBe(0);
    const id = await invite(c.admin, address);
    const { provider, heard } = transport();
    await tick(provider);
    expect(to(heard)).toEqual([address]);
    await pauseCloudMail(w.db.admin);
    await scheduleOn();
    expect(codeOf(await as(c.admin, 'invitation.resend', { invitationId: id }))).toBe('applied');
    expect((await release('staff')).status).toBe(0);
    await tick(provider);
    expect(heard).toHaveLength(1);
    // The mailed token is still the newest, which is the one an acceptance takes.
    const [newest] = await w.db.admin.execute<{ mailed: boolean }>(
      `select exists (select 1 from invitation_delivery_attempts a
          where a.token_id = t.id and a.state = 'accepted') as mailed
         from enrolment_tokens t where t.invitation_id = $1
        order by t.created_at desc, t.id desc limit 1`,
      [id],
    );
    expect(newest).toEqual({ mailed: true });
  });

  it("staff alone lets no client's mail go, and leaves it waiting for a release of its own", async () => {
    const client = await placed();
    expect(codeOf(await inviteLogin(c.admin, client))).toBe('applied');
    const { provider, heard } = transport();
    expect((await release('staff')).status).toBe(0);
    const teammate = addressFor('teammate');
    await invite(c.admin, teammate);
    await tick(provider);
    await tick(provider);
    expect(to(heard)).toEqual([teammate]);
    expect(await waits('client')).toEqual({ invitation: '1/0' });
    expect((await release('client', { sendWaiting: true })).status).toBe(0);
    await tick(provider);
    expect(to(heard)).toEqual([teammate, client.address].toSorted());
  });

  it('what an earlier release prepared goes no more', async () => {
    expect((await release('staff')).status).toBe(0);
    await invite(c.admin);
    // The provider is out of reach, so the message stays prepared, to be tried again.
    await tick({
      ...transport().provider,
      send: async () => await Promise.resolve({ kind: 'unsent' }),
    });
    await pauseCloudMail(w.db.admin, 'staff');
    await scheduleOn();
    expect(await waits('staff')).toEqual({ invitation: '1/0' });
    expect((await release('staff')).status).toBe(0);
    expect(
      await w.db.admin.execute(
        "select state, ciphertext, needs_attention from ops.mail_jobs where kind = 'invitation'",
      ),
    ).toEqual([{ state: 'cancelled', ciphertext: null, needs_attention: false }]);
    const { provider, heard } = transport();
    await tick(provider);
    expect(to(heard)).toEqual([]);
  });

  it("is held in every business, by an owner's login that is no superuser, as when hosted", async () => {
    const both = [await invite(c.admin), await invite(c.bravoAdmin)];
    expect(await waits('staff')).toEqual({ invitation: '2/0' });
    const own = await hostedAdmin();
    try {
      const done = await release('staff', { admin: own.admin });
      expect(done.status, done.printed).toBe(0);
      expect(await waits('staff')).toEqual({});
      const kept = `select business_id, state, evidence from invitation_delivery_attempts
        where invitation_id = any($1::uuid[]) order by business_id = $2 desc`;
      const held = { state: 'failed', evidence: WITHHELD };
      expect(await w.db.admin.execute(kept, [both, w.alpha])).toEqual([
        { business_id: w.alpha, ...held },
        { business_id: w.bravo, ...held },
      ]);
    } finally {
      await own.close();
    }
  });
});

describe.skipIf(noDatabase)('mail that waited, with the choice', () => {
  it('each still good goes once, however often it was asked for', async () => {
    const open = addressFor('open');
    const pressed = await invite(c.admin, open);
    for (let n = 0; n < 2; n += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one press at a time
      const press = await as(c.admin, 'invitation.resend', { invitationId: pressed });
      expect(codeOf(press)).toBe('applied');
    }
    await lapsedInvitation();
    const ended = await invite(c.admin);
    expect(codeOf(await as(c.admin, 'invitation.revoke', { invitationId: ended }))).toBe('applied');
    await oldNotice('decision');
    // One would go; the lapsed and the taken back are counted beside it, never as waiting.
    expect(await cloudMailStatus(w.db.admin)).toMatchObject({
      waiting: [
        { recipient_class: 'staff', kind: 'invitation', waiting: 1, mails: 1, stopped: 2 },
        { recipient_class: 'staff', kind: 'notice_at_once', waiting: 1, mails: 1, stopped: 0 },
      ],
    });
    const done = await release('staff', { sendWaiting: true });
    expect(done.status, done.printed).toBe(0);
    expect(done.printed).toContain('What waited IS SENT: up to 2 mails.');
    const { provider, heard } = transport();
    await tick(provider);
    await tick(provider);
    expect(to(heard)).toEqual([open, w.canary].toSorted());
    expect(await waits('staff')).toEqual({});
  });

  it.each([true, false])(
    'a lapsed invitation is counted and never sent, with send-waiting %s',
    async (sendWaiting) => {
      await lapsedInvitation();
      expect(await cloudMailStatus(w.db.admin)).toMatchObject({
        waiting: [{ recipient_class: 'staff', kind: 'invitation', waiting: 0, stopped: 1 }],
      });
      const done = await release('staff', { sendWaiting });
      expect(done.status, done.printed).toBe(0);
      expect(done.printed).toContain('invitation: 0 waiting (0 mails), 1 run out or stopped');
      const { provider, heard } = transport();
      await tick(provider);
      expect(heard).toEqual([]);
    },
  );
});

describe.skipIf(noDatabase)('a worker beside the release', () => {
  it('sends none of it when its pass starts while the release is being written', async () => {
    const [notice] = (await oneOfEach()).notices;
    const own = anotherAdmin();
    const { provider, heard } = transport();
    // The release stops on the notice, the last thing it holds back, with the gate in its hands.
    const held = await hold(
      w.db.appUrl,
      w.alpha,
      async (tx) =>
        await tx.query('select id from public.inbox_items where id = $1 for update', [notice]),
    );
    const releasing = release('staff', { admin: own });
    let beside: Promise<void> | undefined;
    try {
      await waitingOn(w.db.admin, 'transactionid', 'inbox_delivery_attempts');
      beside = pass(provider);
    } finally {
      // Let go whatever happened, or the next case waits on this one's lock.
      await held.letGo();
      await Promise.allSettled([releasing, beside]);
      await own.close();
    }
    expect((await releasing).status).toBe(0);
    await tick(provider);
    expect(to(heard)).toEqual([]);
  });

  it('holds the release off while its pass has the lease, since it may be past its check', async () => {
    await oneOfEach();
    await w.db.admin.execute(
      "update ops.mail_control set lease_id = gen_random_uuid(), lease_until = now() + interval '1 minute'",
    );
    const done = await release('staff');
    expect(done.status).toBe(1);
    expect(done.printed).toContain('a sending pass is running');
    expect(await waits('staff')).toEqual(EACH);
    expect(await control()).toMatchObject({ mode: 'off', release_classes: [] });
  });
});
