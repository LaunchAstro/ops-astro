// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: a lease claim is refused, and leaves no lease, when its reservation, attempt, gate, lineage, task or holder stops qualifying before the claim or while it waits
//
// Each fact that makes work claimable, or its holder able to claim it, changed
// once before the claim and once while the claim waits inside `take_lease`'s
// insert. Both claims are refused for the same reason and leave no lease. The
// facts a revocation changes (grant, version, delegation) are in
// `lease-claims-hold-under-concurrent-writers.test.ts`.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import {
  openSchedules,
  reasonOf,
  settle,
  type Detail,
  type Schedules,
} from '../runtime/schedules-harness.ts';
import { approvedWork, claimBehind, takeLease } from './lease-guard-support.ts';

const serverUrl = databaseUrlFromEnvironment();
const NOT_CLAIMABLE = /^23514 .*not claimable/u;
const NOT_COVERED = /^42501 .*authority does not cover/u;

/** What each case changes: `$1` is the reservation, `$2` the holder's actor. */
const FACTS: readonly (readonly [string, string, RegExp])[] = [
  [
    'the reservation is no longer held',
    `update public.reservations set state = 'quarantined' where id = $1 and $2::uuid is not null`,
    NOT_CLAIMABLE,
  ],
  [
    'its attempt is no longer reserved',
    `update public.attempts set state = 'quarantined'
      where reservation_id = $1 and $2::uuid is not null`,
    NOT_CLAIMABLE,
  ],
  [
    'its gate is no longer approved',
    `update public.gates g set state = 'superseded' from public.reservations r
      where r.id = $1 and g.version_id = r.version_id and $2::uuid is not null`,
    NOT_CLAIMABLE,
  ],
  [
    'its lineage has ended',
    `update public.proposal_lineages l
        set state = 'cancelled', terminal_reason = 'synthetic', terminal_at = now()
       from public.reservations r join public.planned_runs p on p.id = r.run_id
      where r.id = $1 and l.id = p.lineage_id and $2::uuid is not null`,
    NOT_CLAIMABLE,
  ],
  [
    'its task is in the trash',
    `update public.records t
        set deleted_at = now(), deleted_by_actor_id = $2, trash_batch_id = gen_random_uuid()
       from public.reservations r join public.planned_runs p on p.id = r.run_id
      where r.id = $1 and t.id = p.task_id`,
    NOT_CLAIMABLE,
  ],
  [
    'its holder is deactivated',
    `update public.actors set active = false, deactivated_at = now()
      where id = $2 and $1::uuid is not null`,
    NOT_COVERED,
  ],
];

// eslint-disable-next-line max-lines-per-function -- one world, its table of facts
describe.skipIf(serverUrl === undefined)('a lease claim judges every fact twice', () => {
  let s: Schedules;

  beforeAll(async () => {
    s = await openSchedules('lease_facts', 1_000_000);
  }, 180_000);

  afterAll(async () => {
    await s?.db.drop();
  });

  const holder = async (): Promise<Member> => {
    const member = await enrol(s.db.app, s.business, `holder-${randomUUID().slice(0, 8)}`);
    await s.db.app.withBusiness(s.business, async (tx) => await grantTo(tx, member, 'write'));
    return member;
  };

  const claim = (work: Detail, actorId: string) => [
    randomUUID(),
    work['reservationId'],
    null,
    actorId,
    s.decider.personId,
    new Date(Date.now() + 600_000),
    'task',
  ];

  const change = async (text: string, work: Detail, actorId: string): Promise<void> => {
    const changed = await s.db.admin.execute(`${text} returning 1 as changed`, [
      work['reservationId'],
      actorId,
    ]);
    expect(changed).toHaveLength(1);
  };

  const leases = async (work: Detail) =>
    await s.db.admin.execute('select 1 from public.leases where task_id = $1', [work['taskId']]);

  it.each(FACTS)(
    'refused when %s, before the claim or during its wait',
    async (_, text, reason) => {
      const early = { work: await approvedWork(s), actorId: (await holder()).actorId };
      await change(text, early.work, early.actorId);
      const [before] = await settle([
        s.db.app.withBusiness(
          s.business,
          async (tx) => await takeLease(tx, claim(early.work, early.actorId)),
        ),
      ]);
      expect(reasonOf(before as PromiseSettledResult<number>)).toMatch(reason);
      expect(await leases(early.work)).toHaveLength(0);

      const late = { work: await approvedWork(s), actorId: (await holder()).actorId };
      const during = await claimBehind(
        s,
        async (tx) => await takeLease(tx, claim(late.work, s.decider.actorId)),
        claim(late.work, late.actorId),
        'rollback',
        async () => {
          await change(text, late.work, late.actorId);
        },
      );
      expect(reasonOf(during)).toMatch(reason);
      expect(await leases(late.work)).toHaveLength(0);
    },
  );
});
