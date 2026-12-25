// SPDX-License-Identifier: AGPL-3.0-only
//
// #3822, as #2402 was for a pin: `access.end` takes the person's grants, then
// the tasks their live work holds. An agent inside the person's delegation
// takes no access lock at the door, so a review write that locked its task
// first and the grants after could close a cycle with it, which Postgres breaks
// by aborting one (40P01). `review.open`, `review.capture` and
// `review.record_run_review` hold those grants before the task. The command
// entry retries a 40P01 once, so each side's statements are watched for one.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  connect,
  type Database,
  type TransactionQuery,
} from '../../packages/core-records/src/index.ts';
import { mintDelegation } from '../../packages/core-records/src/authority/delegations.ts';
import { executeAgentCommand } from '../../packages/core-commands/src/commands/agent-envelope.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { latch } from '../support/lock-wait-race.ts';
import { codeOf, detailOf } from '../commands/agent-fixture.ts';
import { grantTo } from '../commands/fixture.ts';
import { agentLogin } from './c35-landing.ts';
import { ABOUT, c35World, PAGE, pickUpReviewed, underReview, type C35World } from './c35-world.ts';
import { openedOf } from './c35-x-world.ts';
import { pickUpForVerdict, verdictBody } from './verdict-pickup.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) console.warn('#3822 review and access.end: DATABASE_URL is unset.');

/** One agent call: the credential it presents and the body it sends. */
interface AgentWrite {
  readonly taskId: string;
  readonly credential: string;
  readonly body: Readonly<Record<string, unknown>>;
}

/** ava's delegation to the fixture's agent: `review:write` on `taskId` alone. */
const writeOn = async (w: C35World, taskId: string): Promise<string> =>
  await w.world.db.app.withBusiness(w.world.business, async (tx) => {
    const minted = await mintDelegation(tx, {
      agentActorId: w.world.agentActorId,
      delegatePersonId: w.ava.personId,
      mintedByActorId: w.ava.actorId,
      purpose: `review_end_${randomUUID().slice(0, 8)}`,
      collections: ['review'],
      actions: ['write'],
      purposeScope: { kind: 'record', id: taskId },
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    if (!minted.ok) throw new Error(`mintDelegation refused ${minted.refusal.code}`);
    return minted.value.credential;
  });

/** Each write on a task of ava's live work, which `access.end` of her locks. */
const WRITES: Readonly<Record<string, (w: C35World) => Promise<AgentWrite>>> = {
  'review.open': async (w) => {
    const reviewed = await underReview(w, 'open and access.end');
    await pickUpReviewed(w, reviewed);
    const { taskId } = reviewed;
    const body = { command: 'review.open', taskId, pageUrl: PAGE, path: ABOUT };
    return {
      taskId,
      credential: await writeOn(w, taskId),
      body: { ...body, sourceRevision: 'rev-race' },
    };
  },
  'review.capture': async (w) => {
    const reviewed = await underReview(w, 'capture and access.end');
    await pickUpReviewed(w, reviewed);
    const { taskId } = reviewed;
    const { revisionId } = openedOf(detailOf(await w.open(w.ava, { taskId })));
    return {
      taskId,
      credential: await writeOn(w, taskId),
      body: { command: 'review.capture', revisionId },
    };
  },
  'review.record_run_review': async (w) => {
    const at = await pickUpForVerdict(w, 'verdict and access.end');
    return { taskId: at.taskId, credential: at.credential, body: verdictBody(at) };
  },
};

/** An app database of its own, each 40P01 noted; it pauses once it share-locks `taskId`. */
function watched(w: C35World, side: string, deadlocks: string[], taskId?: string) {
  const db = connect(w.world.db.appUrl);
  const reached = latch();
  const resume = latch();
  let pid = 0;
  const watch = (tx: TransactionQuery): TransactionQuery => ({
    businessId: tx.businessId,
    savepoint: (work) => tx.savepoint(work),
    query: async <Row>(sql: string, parameters?: readonly unknown[]) => {
      let rows: readonly Row[];
      try {
        rows = await tx.query<Row>(sql, parameters);
      } catch (error) {
        if ((error as { code?: string }).code === '40P01') deadlocks.push(side);
        throw error;
      }
      const task = sql.includes('for share of r') && parameters?.[1] === taskId;
      if (taskId !== undefined && task) {
        reached.open();
        await resume.promise;
      }
      return rows;
    },
  });
  const database: Database = {
    log: db.log,
    close: () => db.close(),
    withBusiness: (businessId, run) =>
      db.withBusiness(businessId, async (tx) => {
        const [backend] = await tx.query<{ pid: number }>('select pg_backend_pid() as pid');
        pid = backend?.pid ?? 0;
        return await run(watch(tx));
      }),
  };
  return { database, reached, resume, pid: () => pid };
}

/** True once some backend waits on `pid`'s locks. */
async function blockedBy(w: C35World, pid: number): Promise<boolean> {
  const [row] = await w.world.db.admin.execute<{ readonly blocked: boolean }>(
    `select exists(select 1 from pg_stat_activity where datname = current_database()
        and wait_event_type = 'Lock' and $1::int = any(pg_blocking_pids(pid))) as blocked`,
    [pid],
  );
  return row?.blocked === true;
}

const answer = async (sent: Promise<CommandResult>): Promise<string> =>
  await sent.then(codeOf, (error: { code?: string }) => `threw ${error.code ?? 'error'}`);

/** The write paused as it holds its task; access.end of ava until it waits; then the write let go. */
async function raced(w: C35World, name: string, write: AgentWrite) {
  const deadlocks: string[] = [];
  const paused = watched(w, name, deadlocks, write.taskId);
  const other = watched(w, 'access.end', deadlocks);
  const writing = answer(
    executeAgentCommand(paused.database, w.world.business, agentLogin(w), write.credential, {
      operationId: randomUUID(),
      ...write.body,
    } as never) as Promise<CommandResult>,
  );
  let ending: Promise<string> | undefined;
  try {
    // Holding its task, or already answered without it, which the assertion then shows.
    const held = await Promise.race([
      paused.reached.promise.then(() => true),
      writing.then(() => false),
    ]);
    ending = answer(
      executeCommand(other.database, w.world.business, w.admin.presented, 'api', {
        command: 'access.end',
        operationId: randomUUID(),
        holderId: w.ava.personId,
      } as never),
    );
    if (held) {
      await expect
        .poll(async () => await blockedBy(w, paused.pid()), { timeout: 10_000 })
        .toBe(true);
    }
    paused.resume.open();
    const [written, ended] = await Promise.all([writing, ending]);
    return { held, written, ended, deadlocks };
  } finally {
    paused.resume.open();
    await Promise.allSettled([writing, ending]);
    await paused.database.close();
    await other.database.close();
  }
}

describe.skipIf(serverUrl === undefined)('an agent’s review write and access.end', () => {
  it.each(Object.keys(WRITES))(
    '%s paused as it holds its task, and access.end of its person, settle with no deadlock',
    async (name) => {
      const w = await c35World(`end${name.replaceAll(/[^a-z]/gu, '')}`);
      try {
        await w.world.db.app.withBusiness(w.world.business, async (tx) => {
          await grantTo(tx, w.admin, 'manage', undefined, false, 'access');
        });
        const write = await WRITES[name]?.(w);
        if (write === undefined) throw new Error(`no write ${name}`);
        // The write held ava's grants before her access ended: it lands, and access.end follows.
        expect(await raced(w, name, write)).toStrictEqual({
          held: true,
          written: 'not-a-refusal',
          ended: 'not-a-refusal',
          deadlocks: [],
        });
      } finally {
        await w.world.drop();
      }
    },
    120_000,
  );
});
