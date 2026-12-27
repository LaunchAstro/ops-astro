// SPDX-License-Identifier: AGPL-3.0-only
//
// #3822: what the races of an agent's three review writes share. Each write is
// for ava, on a task of her live work, so `access.end` of her locks that task
// too. A watched database notes each statement that fails, inside a savepoint
// or out of one, and lets a test stop the write before or after a statement.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import {
  connect,
  type Database,
  type TransactionQuery,
} from '../../packages/core-records/src/index.ts';
import { mintDelegation } from '../../packages/core-records/src/authority/delegations.ts';
import { executeAgentCommand } from '../../packages/core-commands/src/commands/agent-envelope.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { codeOf, detailOf } from '../commands/agent-fixture.ts';
import { agentLogin } from './c35-landing.ts';
import { ABOUT, PAGE, pickUpReviewed, underReview, type C35World } from './c35-world.ts';
import { openedOf } from './c35-x-world.ts';
import { pickUpForVerdict, verdictBody } from './verdict-lease.ts';

/** One agent call: the credential it presents and the body it sends, on a review of `taskId`. */
export interface AgentWrite {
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
      purpose: `review_race_${randomUUID().slice(0, 8)}`,
      collections: ['review'],
      actions: ['write'],
      purposeScope: { kind: 'record', id: taskId },
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    if (!minted.ok) throw new Error(`mintDelegation refused ${minted.refusal.code}`);
    return minted.value.credential;
  });

const WRITES: Readonly<Record<string, (w: C35World) => Promise<AgentWrite>>> = {
  'review.open': async (w) => {
    const reviewed = await underReview(w, 'an open that races');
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
    const reviewed = await underReview(w, 'a capture that races');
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
    const at = await pickUpForVerdict(w, 'a verdict that races');
    return { taskId: at.taskId, credential: at.credential, body: verdictBody(at) };
  },
};

/** The three writes by name, and one of them made ready to send. */
export const WRITE_NAMES: readonly string[] = Object.keys(WRITES);
export async function readyWrite(w: C35World, name: string): Promise<AgentWrite> {
  const write = await WRITES[name]?.(w);
  if (write === undefined) throw new Error(`no write ${name}`);
  return write;
}

type Step = (sql: string, parameters: readonly unknown[]) => Promise<void>;

export interface Watched {
  readonly database: Database;
  /** The backend its latest transaction runs on. */
  readonly pid: () => number;
  /** The code of each statement that failed, in order. */
  readonly faults: readonly string[];
}

/** An app database of its own; `before` and `after` run at each statement of a transaction. */
export function watched(
  w: C35World,
  steps: { readonly before?: Step; readonly after?: Step } = {},
): Watched {
  const db = connect(w.world.db.appUrl);
  const faults: string[] = [];
  let pid = 0;
  const watch = (tx: TransactionQuery): TransactionQuery => ({
    businessId: tx.businessId,
    savepoint: async (work) => await tx.savepoint(async (inner) => await work(watch(inner))),
    query: async <Row>(sql: string, parameters: readonly unknown[] = []) => {
      await steps.before?.(sql, parameters);
      let rows: readonly Row[];
      try {
        rows = await tx.query<Row>(sql, parameters);
      } catch (error) {
        faults.push((error as { readonly code?: string }).code ?? 'unknown');
        throw error;
      }
      await steps.after?.(sql, parameters);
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
  return { database, pid: () => pid, faults };
}

/** Whether this statement share-locks `taskId`, as each write does first. */
export const locksTask = (sql: string, parameters: readonly unknown[], taskId: string): boolean =>
  sql.includes('for share of r') && parameters[1] === taskId;

/** Whether this statement holds grants and waits for one being changed. */
export const waitsForGrants = (sql: string): boolean =>
  sql.includes('from public.grants g') && sql.trimEnd().endsWith('for share');

const answer = async (sent: Promise<CommandResult>): Promise<string> =>
  await sent.then(codeOf, (error: { code?: string }) => `threw ${error.code ?? 'error'}`);

/** The agent's write sent on `database`: its operation, and the answer's code. */
export function sendWrite(
  w: C35World,
  write: AgentWrite,
  database: Database,
): { readonly operationId: string; readonly answered: Promise<string> } {
  const operationId = randomUUID();
  const answered = answer(
    executeAgentCommand(database, w.world.business, agentLogin(w), write.credential, {
      operationId,
      ...write.body,
    } as never) as Promise<CommandResult>,
  );
  return { operationId, answered };
}

/** `body` sent by the world's manager on `database`: the answer's code. */
export const asManager = async (
  w: C35World,
  body: Readonly<Record<string, unknown>>,
  database: Database,
): Promise<string> =>
  await answer(
    executeCommand(database, w.world.business, w.admin.presented, 'api', {
      operationId: randomUUID(),
      ...body,
    } as never),
  );

/** Waits until some backend waits on `pid`'s locks. */
export async function untilBlockedBy(w: C35World, pid: number): Promise<void> {
  const blocked = async (): Promise<boolean> => {
    const [row] = await w.world.db.admin.execute<{ readonly blocked: boolean }>(
      `select exists(select 1 from pg_stat_activity where datname = current_database()
          and wait_event_type = 'Lock' and $1::int = any(pg_blocking_pids(pid))) as blocked`,
      [pid],
    );
    return row?.blocked === true;
  };
  await expect.poll(blocked, { timeout: 10_000 }).toBe(true);
}

/** What the three writes keep in this business, counted as the administrator sees it. */
export async function keptBy(w: C35World): Promise<Readonly<Record<string, number>>> {
  const [row] = await w.world.db.admin.execute<Record<string, number>>(
    `select (select count(*)::int from public.review_revisions where business_id = $1) as revisions,
            (select sum(revision_count)::int from public.reviews where business_id = $1) as counted,
            (select count(*)::int from public.review_captures where business_id = $1) as captures,
            (select count(*)::int from public.review_astra_reviews where business_id = $1) as verdicts`,
    [w.world.business],
  );
  if (row === undefined) throw new Error('nothing was counted');
  return { ...row };
}

/** The audit events one operation left, by outcome, and how many register rows it holds. */
export async function trailOf(
  w: C35World,
  operationId: string,
): Promise<{ readonly events: readonly string[]; readonly registered: number }> {
  const events = await w.world.db.admin.execute<{ readonly outcome: string }>(
    'select outcome from public.audit_events where business_id = $1 and operation_id = $2 order by seq',
    [w.world.business, operationId],
  );
  const [row] = await w.world.db.admin.execute<{ readonly n: number }>(
    'select count(*)::int as n from public.operations where business_id = $1 and operation_id = $2',
    [w.world.business, operationId],
  );
  return { events: events.map((event) => event.outcome), registered: row?.n ?? 0 };
}
