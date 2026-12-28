// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A gate decision checks its deadline at full microsecond precision and records no decision at or after expiry.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';
import { decide } from '../../packages/core-runtime/src/decide.ts';
import { TEST_SIGNING_KEY, subjectsOf } from './fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createTask, openSchedules, propose, type Schedules } from './schedules-harness.ts';

function withClock(tx: TenantQuery, at: string): TenantQuery {
  return {
    businessId: tx.businessId,
    query: async (text, parameters) =>
      text === 'select clock_timestamp()::text as at'
        ? await tx.query('select $1::text as at', [at])
        : await tx.query(text, parameters),
  };
}

async function setGateExpiry(s: Schedules, gateId: string): Promise<string> {
  const [ends] = await s.db.admin.execute<{ at: string }>(
    `update public.gates set expires_at = date_trunc('second', clock_timestamp())
          + interval '1 hour 0.1234 seconds' where id = $1
     returning to_char(expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at`,
    [gateId],
  );
  if (ends === undefined) throw new Error('the proposal has no gate');
  expect(ends.at.endsWith('.123400Z')).toBe(true);
  return ends.at;
}

describe.skipIf(databaseUrlFromEnvironment() === undefined)('gate expiry microseconds', () => {
  let s: Schedules;
  beforeAll(async () => {
    s = await openSchedules('gatemicros', 1_000_000);
  }, 180_000);
  afterAll(async () => {
    await s?.db.drop();
  });

  it.each([
    ['123399', 'applied'],
    ['123400', 'GATE_EXPIRED'],
    ['123456', 'GATE_EXPIRED'],
  ])(
    'a decision at microsecond %s answers %s for a gate expiring at 123400',
    async (micros, expected) => {
      const taskId = await createTask(s, 'A gate expiring within a millisecond');
      const proposal = await propose(s, taskId, { maximumMinor: 1_000 });
      const expiresAt = await setGateExpiry(s, String(proposal['gateId']));
      const at = expiresAt.replace('.123400Z', `.${micros}Z`);
      const answer = await s.db.app.withBusiness(
        s.business,
        async (tx) =>
          await decide(withClock(tx, at), {
            gateId: String(proposal['gateId']),
            versionId: String(proposal['versionId']),
            decidedByPersonId: s.decider.personId,
            decidedByActorId: s.decider.actorId,
            subjects: subjectsOf(s.decider),
            collection: 'task',
            decision: 'approve',
            note: 'approved at the locked instant',
            signingKey: TEST_SIGNING_KEY,
            capId: s.capId,
          }),
      );
      expect(answer.ok ? 'applied' : answer.refusal.code).toBe(expected);
      const decisions = await s.db.admin.execute<{ count: number }>(
        `select count(*)::int as count from public.gate_decisions where gate_id = $1`,
        [proposal['gateId']],
      );
      expect(decisions[0]?.count).toBe(expected === 'applied' ? 1 : 0);
    },
  );
});
