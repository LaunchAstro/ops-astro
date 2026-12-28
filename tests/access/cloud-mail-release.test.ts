// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Hosted mail is released for one named class while the other stays as it was, the switch and its audit event commit together or not at all, one of two runs at once is refused, missing parts are named without a database fault, and a pause closes the switch even when its record cannot be written.
/* eslint-disable max-lines-per-function -- each case keeps the act, the switch and the audit it left together */
//
// Releasing one class of hosted mail and pausing it again, on a real database (#3890): the other
// class stays as it was, the switch and its audit event go together or not at all, a part that is
// missing is named and never a database fault, and of two runs at once one is refused. What
// becomes of mail that waited is cloud-mail-release-holds.test.ts.

import { describe, expect, it } from 'vitest';
import { withCredentialKeys } from '../../packages/core-records/src/authority/credential-keys.ts';
import { mailSwitch, pauseCloudMail, runMailPause } from '../../scripts/ops/cloud-mail-control.ts';
import type { ReleaseClass } from '../../scripts/ops/cloud-mail-waiting.ts';
import { gate as latch } from '../support/lock-waits.ts';
import { c, invite } from './c39-t-world.ts';
import { cloud, noDatabase, w } from './cloud-mail-world.ts';
import {
  anotherAdmin,
  audited,
  chainEnd,
  control,
  planted,
  release,
  scheduleOn,
  useReleaseWorld,
  waits,
} from './cloud-mail-release-world.ts';

useReleaseWorld();

const NO_KEYS = { ok: false, problem: 'made up' } as const;
const workers = async (active: boolean): Promise<void> => {
  await w.db.admin.execute(
    "update actors set active = $1, deactivated_at = case when $1 then null else now() end where kind = 'worker'",
    [active],
  );
};
const ownerTest = async (state: string): Promise<void> => {
  const set = 'update ops.mail_jobs set state = $1 where id = $2';
  await w.db.admin.execute(set, [state, planted.test]);
};
const notDeployed = async (): Promise<Response> =>
  await Promise.resolve(new Response('', { status: 404 }));
/** The installation set to real data with its items open, past the one-way trigger. */
const installation = async (mode: 'real' | 'made-up'): Promise<void> => {
  await w.db.admin.execute('alter table ops.installation disable trigger installation_one_way');
  await w.db.admin.execute('update ops.installation set mode = $1', [mode]);
  await w.db.admin.execute('alter table ops.installation enable trigger installation_one_way');
};
const pause = async (only?: ReleaseClass): Promise<{ status: 0 | 1; printed: string }> => {
  const lines: string[] = [];
  const status = await runMailPause(w.db.admin, only, (line) => lines.push(line));
  return { status, printed: lines.join('\n') };
};

describe.skipIf(noDatabase)('releasing one class of hosted mail', () => {
  it('releases staff alone, then client beside it, each audited as the operator, and never spends the test', async () => {
    const from = await chainEnd();
    const staff = await release('staff');
    expect(staff.status, staff.printed).toBe(0);
    expect(staff.printed).toContain('released staff. The switch now reads: live for staff.');
    expect(await control()).toEqual({
      mode: 'live',
      release_classes: ['staff'],
      owner_test_job: planted.test,
      day_reserved: 0,
    });
    const both = await release('client');
    expect(both.status, both.printed).toBe(0);
    expect(both.printed).toContain('now: live for staff. After: live for staff and client.');
    expect(await control()).toMatchObject({ mode: 'live', release_classes: ['staff', 'client'] });
    expect(await audited(from)).toEqual([
      { command: 'mail.release_staff', actor_id: c.admin.actorId },
      { command: 'mail.release_client', actor_id: c.admin.actorId },
    ]);
    // The switch's own evidence names both events, after the owner's word for the test.
    const { evidence } = await mailSwitch(w.db.admin.execute);
    expect(evidence).toMatch(
      /^made-up owner approval; staff released, what waited held back, audit [\da-f-]{36}; client released, /u,
    );
    for (const printed of [staff.printed, both.printed]) {
      expect(printed).not.toContain('made-up owner approval');
      expect(printed).not.toContain('@');
    }
    const twice = await release('staff');
    expect(twice.status).toBe(1);
    expect(twice.printed).toContain('staff is released already');
  });

  it('writes the switch, the holding back and the audit event together, or none of them', async () => {
    await invite(c.admin);
    const from = await chainEnd();
    expect(await waits('staff')).toEqual({ invitation: '1/0' });
    // The audit event is the last thing written before the switch: without a key it cannot be.
    await expect(withCredentialKeys(NO_KEYS, async () => await release('staff'))).rejects.toThrow(
      'audit keyring unavailable',
    );
    expect(await control()).toMatchObject({ mode: 'off', release_classes: [] });
    expect(await waits('staff')).toEqual({ invitation: '1/0' });
    expect(await audited(from)).toEqual([]);
  });

  it('lets one of two runs at once win and refuses the other', async () => {
    const from = await chainEnd();
    const own = [anotherAdmin(), anotherAdmin()];
    const both = latch();
    let typed = 0;
    // Each has looked by the time either is answered, so both hold the same look.
    const ask = async (): Promise<string> => {
      typed += 1;
      if (typed === 2) both.release();
      await both.promise;
      return 'release staff';
    };
    try {
      const runs = await Promise.all(
        own.map(async (admin) => await release('staff', { admin, seams: { ask } })),
      );
      expect(runs.map((run) => run.status).toSorted()).toEqual([0, 1]);
      expect(runs.find((run) => run.status === 1)?.printed).toContain(
        'something changed since the look',
      );
    } finally {
      await Promise.all(own.map(async (admin) => await admin.close()));
    }
    expect(await audited(from)).toHaveLength(1);
    expect(await control()).toMatchObject({ mode: 'live', release_classes: ['staff'] });
  });

  it('names every missing part in one answer where the scheduler was never installed', async () => {
    await w.db.admin.execute('drop schema cron cascade; drop schema net cascade');
    await w.db.admin.execute('update ops.mail_control set owner_test_job = null');
    await workers(false);
    try {
      const done = await release('staff', { seams: { request: notDeployed } });
      expect(done.status).toBe(1);
      expect(done.asked).toBe(0);
      for (const part of [
        'ops-mail is not deployed',
        'no active mail worker',
        'pg_cron is not there',
        'pg_net is not there',
        'the mail schedule is not installed',
        'has not been sent',
      ])
        expect(done.printed).toContain(part);
      expect(await control()).toMatchObject({ mode: 'off', release_classes: [] });
      // A pause still closes the switch there.
      expect(await pauseCloudMail(w.db.admin)).toMatchObject({ after: { mode: 'off' } });
    } finally {
      await workers(true);
    }
  });

  it("keeps the first-client gate's own rule: with an item open, client mail is not released", async () => {
    await installation('real');
    try {
      const client = await release('client');
      expect(client.status).toBe(1);
      expect(client.printed).toContain('first-client gate still has open items');
      expect(await control()).toMatchObject({ mode: 'off' });
      expect((await release('staff')).status).toBe(0);
    } finally {
      await installation('made-up');
    }
  });

  it('refuses when the test was sent and not delivered, or its worker is off', async () => {
    await ownerTest('accepted');
    expect((await release('staff')).printed).toContain('is accepted, not delivered');
    await ownerTest('delivered');
    await workers(false);
    try {
      const off = await release('staff');
      expect(off.status).toBe(1);
      expect(off.printed).toContain('no active mail worker');
    } finally {
      await workers(true);
    }
    expect(await control()).toMatchObject({ mode: 'off', owner_test_job: planted.test });
  });
});

describe.skipIf(noDatabase)('pausing a released class', () => {
  it('stops one class and leaves the other, then both, each audited, and a release asks again', async () => {
    await release('staff');
    await release('client');
    const from = await chainEnd();
    expect(await pause('staff')).toEqual({
      status: 0,
      printed: 'cloud-mail: stopped staff. The switch now reads: live for client.',
    });
    expect(await w.db.admin.execute('select active from cron.job')).toEqual([{ active: true }]);
    expect(await pause()).toEqual({
      status: 0,
      printed: 'cloud-mail: stopped client. The switch now reads: off.',
    });
    expect(await w.db.admin.execute('select active from cron.job')).toEqual([{ active: false }]);
    expect(await control()).toMatchObject({ mode: 'off', release_classes: [] });
    expect(await audited(from)).toEqual([
      { command: 'mail.pause_staff', actor_id: cloud.worker },
      { command: 'mail.pause_client', actor_id: cloud.worker },
    ]);
    // Nothing is left to stop: no event, no fault.
    expect((await pause('client')).printed).toContain('no class was released');
    expect(await audited(from)).toHaveLength(2);
    await scheduleOn();
    expect((await release('client')).asked).toBe(1);
    // The class paused earlier does not come back with it.
    expect(await control()).toMatchObject({ mode: 'live', release_classes: ['client'] });
  });

  it('says what may already have gone and that a pass was running', async () => {
    await release('staff');
    await w.db.admin.execute(
      `insert into ops.mail_jobs (business_id, id, kind, item_ids, worker_actor_id, recipient_class,
         address_digest, payload_digest, ciphertext, state, first_possible_at, expires_at)
       values ($1, gen_random_uuid(), 'inbox', array[gen_random_uuid()], $2, 'staff', repeat('a', 64),
         repeat('b', 64), repeat('c', 40), 'dispatching', now(), now() + interval '1 day')`,
      [w.alpha, cloud.worker],
    );
    await w.db.admin.execute(
      "update ops.mail_control set lease_id = gen_random_uuid(), lease_until = now() + interval '1 minute'",
    );
    const done = await pause('staff');
    expect(done.status).toBe(0);
    expect(done.printed).toContain('1 mail(s) may already be with the provider');
    expect(done.printed).toContain('a sending pass was running');
    // Its made-up item is nobody's, so the next case's clean-up must not look for it.
    await w.db.admin.execute("delete from ops.mail_jobs where kind = 'inbox'");
  });

  it('closes the switch even when its audit event cannot be written, and says so in red', async () => {
    await release('staff');
    const from = await chainEnd();
    const done = await withCredentialKeys(NO_KEYS, async () => await pause());
    expect(done.status).toBe(1);
    expect(done.printed).toContain('The switch now reads: off.');
    expect(done.printed).toContain('only the switch was closed');
    expect(await control()).toMatchObject({ mode: 'off', release_classes: [] });
    expect(await audited(from)).toEqual([]);
  });
});
