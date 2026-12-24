// SPDX-License-Identifier: AGPL-3.0-only
//
// The world for AW-01 J's two suites: a business with an active worker, a
// second business with its own, and an agent under a live delegation. The
// approval and version facts come through `ReadOccurrenceAuthority`, the port
// C52-A fills from its own rows under the activation lock (SL13); here a
// stand-in answers from the one occurrence it was built for, so the refusals
// are proved on the real write.

import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll } from 'vitest';
import {
  startOccurrenceRun,
  type OccurrenceAuthority,
  type ReadOccurrenceAuthority,
} from '../../packages/core-commands/src/index.ts';
import type { Database } from '../../packages/core-records/src/index.ts';
import { seedAutomation, type SeededAutomation } from '../automations/seed.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  liveWork,
  openSchedules,
  scalar,
  seedSchedules,
  type Schedules,
  type Work,
} from './schedules-harness.ts';
import { asOwner } from '../support/as-owner.ts';

export const noDatabase: boolean = databaseUrlFromEnvironment() === undefined;

export interface OccurrenceWorld {
  s: Schedules;
  bravo: Schedules;
  worker: string;
  bravoWorker: string;
  /** An agent acting under a live delegation minted by a pickup. */
  work: Work;
}

export const w = {} as OccurrenceWorld;

/** Each business's one automation, owner-written, that its occurrences belong to. */
const seeded = new Map<string, SeededAutomation>();

const automationOf = (on: Schedules): SeededAutomation => {
  const found = seeded.get(on.business);
  if (found === undefined) throw new Error(`no automation seeded for ${on.business}`);
  return found;
};

export const DIGEST: string = createHash('sha256').update('definition bytes').digest('hex');

export async function insertWorker(on: Schedules, active = true): Promise<string> {
  const id = randomUUID();
  await on.db.app.withBusiness(on.business, async (tx) => {
    await asOwner(
      tx,
      `insert into public.actors (business_id, id, kind, active, deactivated_at)
       values ($1, $2, 'worker', $3, case when $3 then null else now() end)`,
      [on.business, id, active],
    );
  });
  return id;
}

export function useOccurrenceWorld(label: string): void {
  beforeAll(async () => {
    if (noDatabase) return;
    w.s = await openSchedules(label, 1_000_000);
    w.bravo = await seedSchedules(w.s.db, `${label}-bravo`, 1_000_000);
    w.worker = await insertWorker(w.s);
    w.bravoWorker = await insertWorker(w.bravo);
    w.work = await liveWork(w.s, `${label}-${randomUUID()}`, 2_000);
    for (const on of [w.s, w.bravo]) {
      // eslint-disable-next-line no-await-in-loop -- one business at a time
      seeded.set(on.business, await seedAutomation(on.db.admin, on.business, on.decider.actorId));
    }
  }, 180_000);
  afterAll(async () => {
    await w.s?.db.drop();
  });
}

export function authorityFor(
  on: Schedules,
  overrides: Partial<OccurrenceAuthority> = {},
): OccurrenceAuthority {
  return {
    approvalId: randomUUID(),
    approvalState: 'standing',
    approverActorId: on.decider.actorId,
    definitionId: automationOf(on).definitionId,
    definitionVersionId: automationOf(on).versionId,
    versionState: 'released',
    contentDigest: DIGEST,
    contentSize: 42,
    clientId: null,
    title: `nightly reconciliation ${randomUUID()}`,
    ...overrides,
  };
}

/**
 * A real occurrence of the business's automation, owner-written, for a run to
 * name: the run's origin keys reach C33's occurrence and definition rows, and
 * only an approved occurrence starts a run. Any other outcome names no approval.
 */
export async function occurrence(on: Schedules, outcome = 'approved'): Promise<string> {
  const id = randomUUID();
  const { activationId, versionId, approvalId } = automationOf(on);
  await on.db.admin.execute(
    `insert into public.activation_occurrences
       (business_id, id, activation_id, version_id, event_id, outcome, approval_id)
     values ($1, $2, $3, $4, $5, $6, case when $6 = 'approved' then $7::uuid end)`,
    [on.business, id, activationId, versionId, `aw01-${id}`, outcome, approvalId],
  );
  return id;
}

/** The stand-in for C52-A's read: one occurrence, its facts. */
export const readerFor =
  (occurrenceId: string, authority: OccurrenceAuthority | undefined): ReadOccurrenceAuthority =>
  async (_tx, asked) =>
    await Promise.resolve(asked === occurrenceId ? authority : undefined);

export async function start(
  on: Schedules,
  occurrenceId: string,
  authority: OccurrenceAuthority | undefined,
  workerActorId: string,
  database: Database = on.db.app,
): ReturnType<typeof startOccurrenceRun> {
  return await database.withBusiness(
    on.business,
    async (tx) =>
      await startOccurrenceRun(
        tx,
        { occurrenceId, workerActorId },
        readerFor(occurrenceId, authority),
      ),
  );
}

export const codeOf = (result: Awaited<ReturnType<typeof start>>): string =>
  result.ok ? 'applied' : result.refusal.code;

export interface Footprint {
  readonly runs: number;
  readonly records: number;
  readonly pins: number;
  readonly audit: number;
}

/** Everything an occurrence run writes, counted across every business. */
export async function footprint(): Promise<Footprint> {
  const count = async (table: string, where = 'true') =>
    await scalar(w.s, `select count(*)::text as n from public.${table} where ${where}`, []);
  return {
    runs: await count('planned_runs'),
    records: await count('records'),
    pins: await count('run_definition_pins'),
    audit: await count('audit_events', `command = 'occurrence.run_start'`),
  };
}
