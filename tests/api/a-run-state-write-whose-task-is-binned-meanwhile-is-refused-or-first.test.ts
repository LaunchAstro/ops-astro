// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #3822: run.revise_state holds its task before its run, so a revision that meets a bin under way is NOT_FOUND and appends nothing, a bin asked while a revision waits for the run lands after it, and a restored task's run takes its revision as before.
//
// #3822: `run.revise_state` holds its task from its first look at it, before
// the run. A bin already under way is waited for, and the revision then finds
// no task and appends nothing. A bin that comes while the revision waits for
// the run waits its turn behind the revision. So no revision lands on a task
// that is in the trash. Each order is held by a fixture transaction's lock.

import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { afterAll, beforeAll, expect, it as vitestIt } from 'vitest';
import { restoreBatch, trashSubtree } from '../../packages/core-records/src/index.ts';
import { connect } from '../../packages/core-records/src/tenancy/database.ts';
import { pathOf, type CommandName } from '../../packages/core-wire/src/surface.ts';
import { PROPOSAL } from '../acceptance/role-case-bodies.ts';
import { grantTo } from '../commands/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import {
  authorised,
  BUSINESS_KEY,
  createApiFixture,
  post,
  tokenFor,
  type ApiFixture,
} from './fixture.ts';

const noDatabase = databaseUrlFromEnvironment() === undefined;
const it = noDatabase ? vitestIt.skip : vitestIt;

let fixture: ApiFixture;
let api: Hono;
let token: string;

const call = async (via: Hono, command: CommandName, body: Record<string, unknown>) =>
  await post(
    via,
    `/api/b/${BUSINESS_KEY}${pathOf(command)}`,
    { operationId: randomUUID(), ...body },
    authorised(token),
  );

beforeAll(async () => {
  if (noDatabase) return;
  fixture = await createApiFixture('runstatebinned');
  api = fixture.compose();
  token = await tokenFor(fixture.member.presented.subject, { secondFactor: true });
  await fixture.db.app.withBusiness(
    fixture.business,
    async (tx) => await grantTo(tx, fixture.member, 'write', undefined, false, 'run'),
  );
}, 180_000);
afterAll(async () => await fixture?.drop());

interface OnRun {
  readonly recordId: string;
  readonly runId: string;
}

/** A task with a proposed run on it. */
async function proposedRun(): Promise<OnRun> {
  const made = await call(api, 'task.create', { fields: { title: 'Run state and bin race' } });
  if (made.status !== 200) throw new Error(`task.create answered ${made.status}`);
  const recordId = String(made.body['recordId']);
  const proposed = await call(api, 'task.propose', {
    recordId,
    expectedRevision: made.body['revision'],
    ...PROPOSAL,
  });
  const detail = proposed.body['detail'];
  if (typeof detail !== 'object' || detail === null || !('runId' in detail))
    throw new Error(`task.propose answered ${proposed.status} with no run`);
  return { recordId, runId: String(detail.runId) };
}

const revise = async (via: Hono, on: OnRun, expectedVersion = 0) =>
  await call(via, 'run.revise_state', {
    ...on,
    expectedVersion,
    knowledge: ['race text'],
    unknowns: [],
  });

const versions = async (runId: string): Promise<number | undefined> =>
  (
    await fixture.db.admin.execute<{ n: number }>(
      'select count(*)::int as n from public.run_states where business_id = $1 and run_id = $2',
      [fixture.business, runId],
    )
  )[0]?.n;

it('a revision that meets a bin under way waits for it, answers NOT_FOUND and appends nothing; restored, it lands', async () => {
  const on = await proposedRun();
  const writer = connect(fixture.db.appUrl);
  let batchId = '';
  try {
    const bin = await hold(fixture.db.appUrl, fixture.business, async (tx) => {
      const binned = await trashSubtree(tx, {
        rootId: on.recordId,
        actorId: fixture.member.actorId,
      });
      if (!('batchId' in binned)) throw new Error('the fixture could not bin the task');
      ({ batchId } = binned);
    });
    let writing: ReturnType<typeof revise> | undefined;
    try {
      writing = revise(fixture.compose(undefined, undefined, writer), on);
      // Parked on the bin, or already answered, which the assertion below then refuses.
      await Promise.race([writing, waitingOn(fixture.db.admin, 'transactionid', '')]);
    } finally {
      await bin.letGo();
    }
    const answer = await writing;
    expect({ code: answer.body['code'], versions: await versions(on.runId) }).toEqual({
      code: 'NOT_FOUND',
      versions: 0,
    });
    await fixture.db.app.withBusiness(
      fixture.business,
      async (tx) => await restoreBatch(tx, { batchId }),
    );
    expect((await revise(api, on)).status).toBe(200);
    expect(await versions(on.runId)).toBe(1);
  } finally {
    await writer.close();
  }
});

it('a bin asked while a revision waits for its run waits behind the revision, and both land in that order', async () => {
  const on = await proposedRun();
  const writer = connect(fixture.db.appUrl);
  const binner = connect(fixture.db.appUrl);
  let binned = false;
  try {
    const run = await hold(fixture.db.appUrl, fixture.business, async (tx) => {
      await tx.query(
        'select id from public.planned_runs where business_id = $1 and id = $2 for update',
        [tx.businessId, on.runId],
      );
    });
    let writing: ReturnType<typeof revise> | undefined;
    let bin: Promise<unknown> | undefined;
    let first: string | undefined;
    try {
      writing = revise(fixture.compose(undefined, undefined, writer), on);
      await waitingOn(fixture.db.admin, 'transactionid', 'select id from public.planned_runs');
      bin = binner
        .withBusiness(fixture.business, async (tx) => {
          await trashSubtree(tx, { rootId: on.recordId, actorId: fixture.member.actorId });
        })
        .then(() => (binned = true));
      first = await Promise.race([
        bin.then(() => 'the bin'),
        waitingOn(fixture.db.admin, 'transactionid', 'order by id for update').then(
          () => 'the revision',
        ),
      ]);
    } finally {
      await run.letGo();
    }
    const answer = await writing;
    await bin;
    expect({ first, status: answer.status, versions: await versions(on.runId), binned }).toEqual({
      first: 'the revision',
      status: 200,
      versions: 1,
      binned: true,
    });
  } finally {
    await Promise.all([writer.close(), binner.close()]);
  }
});
