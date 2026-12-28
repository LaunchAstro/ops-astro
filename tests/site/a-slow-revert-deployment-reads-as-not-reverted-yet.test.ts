// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A revert whose deployment the provider shows no record of within the lookup window stays not reverted yet, found and read reverted at a later pass and timed from when it was first taken up; one never found ends unknown at the host's last pass with one person task, also with two last passes at once on separate connections and with a lookup that ends after that ask; a deployment for another commit stays unknown; the revert is sent once.
//
// A revert's site deployment the hosting provider shows no record of within
// the revert's lookup window is not reverted yet, never unknown. The revert
// stays accepted with its commit, and each later pass of the host looks the
// deployment up again by that commit. Unknown stays for a deployment found for
// another commit and for one still not found at the host's last pass, which
// asks a person once. The revert is timed from when it was first taken up, and
// no case sends it twice. Every provider is a double: nothing reaches a live
// system.

import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { APPROVED, REVERTED, SEAM, binding, line, proposed } from './c80-site-provider.ts';
import { bound } from './c80-site-ports-bound.ts';
import {
  approved,
  at,
  entries,
  latch,
  receipt,
  serverUrl,
  useRegisterWorld,
  w,
} from './c80-register-world.ts';
import { mergeAndFind, revertForward } from '../../packages/core-connectors/src/index.ts';
import {
  runLivePublish,
  runLiveRevert,
  type RunnerPorts,
} from '../../packages/core-commands/src/index.ts';
import { connect } from '../../packages/core-records/src/tenancy/database.ts';

useRegisterWorld();

/** The contents write: the publish and the revert each send it once. */
const WRITE = 'PUT /repos/agency/site/contents/src/pages/about.md';
const LOOKUP = `GET /v6/deployments?projectId=prj_site&sha=${REVERTED}&target=production&limit=1`;

/** One pass of the host's revert: the runner on fresh ports, its last pass when `lastPass`. */
const pass = async (id: string, ports: RunnerPorts, lastPass = false) =>
  await runLiveRevert(w.world.db.app, at(id), ports, { lastPass });

/** A correction published live through the doubles, its revert's lookups to miss `misses` times. */
async function live(misses: number) {
  const id = await approved();
  const given = await bound(id);
  expect(await runLivePublish(w.world.db.app, at(id), given.ports())).toMatchObject({
    kind: 'recorded',
    state: 'live',
  });
  given.site.state.lookupMisses = misses;
  return { id, ...given };
}

/** The outcome of the correction's latest revert receipt. */
async function revertOutcome(id: string): Promise<string | undefined> {
  const rows = await w.world.db.admin.execute<{ readonly outcome: string }>(
    `select outcome from public.live_correction_receipts
      where correction_id = $1 and step = 'revert' order by created_at desc, id desc limit 1`,
    [id],
  );
  return rows[0]?.outcome;
}

const writes = (sent: readonly Parameters<typeof line>[0][]) =>
  sent.map((one) => line(one)).filter((one) => one === WRITE);

describe.skipIf(serverUrl === undefined)(
  'a slow revert deployment reads as not reverted yet',
  () => {
    it('a revert deployment appearing after 40 s reads revert_accepted, then reverted, from one revert write', async () => {
      // Six lookups 5 s apart at the revert, one more at the host's next pass, found at the pass after.
      const { id, site, ports, raised } = await live(7);
      expect(await pass(id, ports())).toMatchObject({ kind: 'recorded', state: 'live' });
      expect(await revertOutcome(id)).toBe('accepted');
      expect((await receipt(id, 'revert'))['deployment_id']).toEqual({ observed: 'not found yet' });
      expect(await pass(id, ports())).toMatchObject({ kind: 'recorded', state: 'live' });
      expect(await revertOutcome(id)).toBe('accepted');
      expect(await pass(id, ports())).toMatchObject({ kind: 'recorded', state: 'reverted' });
      const observed = await receipt(id, 'revert');
      expect(observed['deployment_id']).toEqual({ observed: 'dpl_reverted' });
      // Timed from when the revert was first taken up, as the register holds it.
      const entry = (await entries(id)).find((one) => one.command === 'site.revert');
      expect(entry?.detail).toMatchObject({ revision: REVERTED });
      expect(entry?.detail['deploymentId']).toBeUndefined();
      expect(observed['decided_at']).toEqual({ observed: entry?.detail['decidedAt'] });
      const decided = Date.parse(String(entry?.detail['decidedAt']));
      expect(Number(observed['revert_interval_ms']?.observed)).toBe(
        Date.parse(String(observed['observed_at']?.observed)) - decided,
      );
      expect(writes(site.sent)).toHaveLength(2);
      expect(site.sent.map((one) => line(one)).filter((one) => one === LOOKUP)).toHaveLength(8);
      expect([raised, (await entries(id)).length]).toEqual([[], 2]);
    });

    it('one never found ends unknown at the host’s last pass, with one person task', async () => {
      const { id, site, ports, raised } = await live(1_000);
      expect(await pass(id, ports())).toMatchObject({ kind: 'recorded', state: 'live' });
      expect(await pass(id, ports())).toMatchObject({ kind: 'recorded', state: 'live' });
      expect(await pass(id, ports(), true)).toMatchObject({
        kind: 'refused',
        code: 'DEPLOYMENT_NOT_FOUND',
        waitsOn: 'person',
      });
      expect(await revertOutcome(id)).toBe('unknown');
      // A host restarted at its cap passes last again: still one task, still one revert.
      expect(await pass(id, ports(), true)).toMatchObject({ code: 'DEPLOYMENT_NOT_FOUND' });
      expect(raised).toEqual(['DEPLOYMENT_NOT_FOUND']);
      expect(writes(site.sent)).toHaveLength(2);
      expect(await w.stateOf(id)).toBe('live');
    });
  },
);

describe.skipIf(serverUrl === undefined)('a revert pass after the last pass asked', () => {
  it('a pass after the last pass asked leaves the ask standing and sends nothing', async () => {
    const { id, site, ports, raised } = await live(1_000);
    expect(await pass(id, ports())).toMatchObject({ kind: 'recorded', state: 'live' });
    expect(await pass(id, ports(), true)).toMatchObject({ code: 'DEPLOYMENT_NOT_FOUND' });
    expect(await pass(id, ports())).toMatchObject({
      kind: 'refused',
      code: 'DEPLOYMENT_NOT_FOUND',
      waitsOn: 'person',
    });
    expect((await receipt(id, 'revert'))['waits_on']).toEqual({ observed: 'person' });
    expect(await revertOutcome(id)).toBe('unknown');
    expect(raised).toEqual(['DEPLOYMENT_NOT_FOUND']);
    expect(writes(site.sent)).toHaveLength(2);
  });

  it('a lookup begun before the last pass asked, ending after it, leaves the ask standing', async () => {
    const { id, site, ports, raised } = await live(1_000);
    expect(await pass(id, ports())).toMatchObject({ kind: 'recorded', state: 'live' });
    const [started, signalStarted] = latch();
    const [resume, signalResume] = latch();
    const earlyPorts = ports();
    const early = pass(id, {
      ...earlyPorts,
      findDeployment: async (revision) => {
        signalStarted();
        await resume;
        return await earlyPorts.findDeployment(revision);
      },
    });
    await started;
    try {
      expect(await pass(id, ports(), true)).toMatchObject({ code: 'DEPLOYMENT_NOT_FOUND' });
    } finally {
      signalResume();
    }
    expect(await early).toMatchObject({ code: 'DEPLOYMENT_NOT_FOUND', waitsOn: 'person' });
    expect(await pass(id, ports(), true)).toMatchObject({ code: 'DEPLOYMENT_NOT_FOUND' });
    expect(raised).toEqual(['DEPLOYMENT_NOT_FOUND']);
    expect(writes(site.sent)).toHaveLength(2);
  });
});

describe.skipIf(serverUrl === undefined)('a revert deployment found still building', () => {
  it('found by a lookup that ends after the last pass asked, it leaves the ask standing', async () => {
    const { id, site, ports, raised } = await live(1_000);
    expect(await pass(id, ports())).toMatchObject({ kind: 'recorded', state: 'live' });
    const [started, signalStarted] = latch();
    const [resume, signalResume] = latch();
    const early = pass(id, {
      ...ports(),
      findDeployment: async () => {
        signalStarted();
        await resume;
        return { kind: 'ok', value: 'dpl_reverted' };
      },
      readDeployment: () =>
        Promise.resolve({ kind: 'ok', value: { revision: REVERTED, served: false } } as const),
    });
    await started;
    try {
      expect(await pass(id, ports(), true)).toMatchObject({ code: 'DEPLOYMENT_NOT_FOUND' });
    } finally {
      signalResume();
    }
    expect(await early).toMatchObject({ kind: 'refused', waitsOn: 'person' });
    expect((await receipt(id, 'revert'))['waits_on']).toEqual({ observed: 'person' });
    expect(await revertOutcome(id)).toBe('unknown');
    // A host restarted at its cap passes last again: the ask stands, still one task.
    expect(await pass(id, ports(), true)).toMatchObject({ code: 'DEPLOYMENT_NOT_FOUND' });
    expect(raised).toEqual(['DEPLOYMENT_NOT_FOUND']);
    expect(writes(site.sent)).toHaveLength(2);
  });
});

describe.skipIf(serverUrl === undefined)('a revert deployment for another commit', () => {
  it('a revert deployment found for another commit at a later pass is unknown, never reverted', async () => {
    const { id, site, ports, raised } = await live(6);
    expect(await pass(id, ports())).toMatchObject({ kind: 'recorded', state: 'live' });
    site.state.lookupCommit = 'c0ffee99';
    const mismatch = { kind: 'refused', code: 'DEPLOYMENT_COMMIT_MISMATCH', waitsOn: 'person' };
    expect(await pass(id, ports())).toEqual(mismatch);
    expect(await revertOutcome(id)).toBe('unknown');
    // Every later pass finds the same answer and asks no one again.
    expect(await pass(id, ports())).toEqual(mismatch);
    expect(raised).toEqual(['DEPLOYMENT_COMMIT_MISMATCH']);
    expect(writes(site.sent)).toHaveLength(2);
  });
});

describe.skipIf(serverUrl === undefined)('two last revert passes at once', () => {
  it('ask a person once about a revert deployment never found, on separate connections', async () => {
    const { id, site, ports, raised } = await live(1_000);
    expect(await pass(id, ports())).toMatchObject({ kind: 'recorded', state: 'live' });
    // A connection each: on one connection the passes would queue, never race.
    const wide = connect(w.world.db.appUrl, { source: 'runtime', max: 4 });
    try {
      const both = await w.world.db.app.withBusiness(w.world.business, async (tx) => {
        await tx.query(
          'select 1 from public.live_corrections where business_id = $1 and id = $2 for update',
          [w.world.business, id],
        );
        const last = { lastPass: true };
        const runs = [1, 2].map(async () => await runLiveRevert(wide, at(id), ports(), last));
        await queuedOnTheCorrection(2);
        return runs;
      });
      for (const answer of await Promise.all(both))
        expect(answer).toMatchObject({ code: 'DEPLOYMENT_NOT_FOUND', waitsOn: 'person' });
    } finally {
      await wide.close();
    }
    expect(raised).toEqual(['DEPLOYMENT_NOT_FOUND']);
    expect(writes(site.sent)).toHaveLength(2);
  });
});

/** Until `count` sessions wait on a lock to read a correction. */
async function queuedOnTheCorrection(count: number): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- polling is sequential
    const [row] = await w.world.db.admin.execute<{ readonly n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where wait_event_type = 'Lock' and query like '%from public.live_corrections c%'`,
    );
    if ((row?.n ?? 0) >= count) return;
    // oxlint-disable-next-line no-await-in-loop -- polling is sequential
    await sleep(25);
  }
  throw new Error('the passes never queued on the correction');
}

describe('the revert binding', () => {
  it('answers a revert commit with no deployment found yet without a deployment, not unknown', async () => {
    const site = proposed();
    expect(await mergeAndFind(binding, APPROVED, site.deps)).toMatchObject({ kind: 'ok' });
    site.state.lookupMisses = 6;
    expect(await revertForward(binding, { seam: SEAM }, site.deps)).toEqual({
      kind: 'ok',
      value: { revision: REVERTED },
    });
    expect(writes(site.sent)).toHaveLength(2);
  });
});
