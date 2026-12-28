// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Lease, delegation and grant expiry are judged at the locked instant's full microsecond precision through the real database driver.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueGrant } from '../../packages/core-records/src/authority/grants.ts';
import { checkAuthorityAt } from '../../packages/core-runtime/src/index.ts';
import { readLease } from '../../packages/core-runtime/src/lease-ownership.ts';
import { enrol } from '../commands/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { liveWork, openSchedules, type Schedules } from './schedules-harness.ts';

const INSTANTS = ['123399', '123400', '123456'] as const;

function withinMillisecond(at: string, micros: string): string {
  return at.replace('.123400Z', `.${micros}Z`);
}

async function leaseExpiry(s: Schedules): Promise<void> {
  const work = await liveWork(s, 'A lease expiring within a millisecond', 1_000);
  const leaseId = String(work.picked['leaseId']);
  const [ends] = await s.db.admin.execute<{ at: string }>(
    `update public.leases set expires_at = '2026-10-12 07:20:00.123400+00' where id = $1
     returning to_char(expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at`,
    [leaseId],
  );
  expect(ends?.at).toBe('2026-10-12T07:20:00.123400Z');
  const expired = await s.db.app.withBusiness(s.business, async (tx) => {
    const before = await readLease(tx, leaseId, '2026-10-12 07:20:00.123399+00');
    const equal = await readLease(tx, leaseId, '2026-10-12 07:20:00.123400+00');
    const after = await readLease(tx, leaseId, '2026-10-12 07:20:00.123456+00');
    return [before?.expired, equal?.expired, after?.expired];
  });
  expect(expired).toEqual([false, true, true]);
}

async function delegationExpiry(s: Schedules): Promise<void> {
  const work = await liveWork(s, 'A delegation expiring within a millisecond', 1_000);
  const leaseId = String(work.picked['leaseId']);
  const [ends] = await s.db.admin.execute<{ at: string }>(
    `update public.delegations d
        set expires_at = date_trunc('second', d.granted_at) + interval '1 hour 0.1234 seconds'
       from public.leases l where l.id = $1 and d.id = l.delegation_id
     returning to_char(d.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at`,
    [leaseId],
  );
  if (ends === undefined) throw new Error('the picked lease has no delegation');
  expect(ends.at.endsWith('.123400Z')).toBe(true);
  const standing = await s.db.app.withBusiness(s.business, async (tx) => {
    const before = await readLease(tx, leaseId, withinMillisecond(ends.at, INSTANTS[0]));
    const equal = await readLease(tx, leaseId, ends.at);
    const after = await readLease(tx, leaseId, withinMillisecond(ends.at, INSTANTS[2]));
    return [before?.delegation_live, equal?.delegation_live, after?.delegation_live];
  });
  expect(standing).toEqual([true, false, false]);
}

async function grantExpiry(s: Schedules): Promise<void> {
  const person = await enrol(s.db.app, s.business, `micro_${randomUUID().slice(0, 8)}`);
  const scope = { kind: 'record', id: randomUUID() } as const;
  const asked = { collection: 'task', action: 'read', scope } as const;
  const subjects = [{ kind: 'person', id: person.personId }] as const;
  const standing = await s.db.app.withBusiness(s.business, async (tx) => {
    const grant = await issueGrant(tx, [], {
      subject: subjects[0],
      scope,
      collection: 'task',
      action: 'read',
      parentGrantId: null,
      grantedByActorId: person.actorId,
    });
    if (!grant.ok) throw new Error(grant.refusal.code);
    const [ends] = await tx.query<{ at: string }>(
      `update public.grants set expires_at = date_trunc('second', clock_timestamp())
              + interval '1 hour 0.1234 seconds' where id = $1
       returning to_char(expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at`,
      [grant.value],
    );
    if (ends === undefined) throw new Error('the issued grant was not found');
    expect(ends.at.endsWith('.123400Z')).toBe(true);
    const before = await checkAuthorityAt(
      tx,
      subjects,
      asked,
      withinMillisecond(ends.at, INSTANTS[0]),
    );
    const equal = await checkAuthorityAt(tx, subjects, asked, ends.at);
    const after = await checkAuthorityAt(
      tx,
      subjects,
      asked,
      withinMillisecond(ends.at, INSTANTS[2]),
    );
    return [before.ok, equal.ok, after.ok];
  });
  expect(standing).toEqual([true, false, false]);
}

describe.skipIf(databaseUrlFromEnvironment() === undefined)('locked instant microseconds', () => {
  let s: Schedules;
  beforeAll(async () => {
    s = await openSchedules('lockedmicros', 1_000_000);
  }, 180_000);
  afterAll(async () => {
    await s?.db.drop();
  });

  it('a lease expires at its exact microsecond within the locked millisecond', async () => {
    await leaseExpiry(s);
  });

  it('a lease delegation stops standing at its exact expiry microsecond', async () => {
    await delegationExpiry(s);
  });

  it('a grant covers nothing at or after its exact expiry microsecond', async () => {
    await grantExpiry(s);
  });
});
