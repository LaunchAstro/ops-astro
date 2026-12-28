// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: its reason is in tests/db/suites-history.json
/* eslint-disable max-lines -- one journey, its bodies and both forms of its cells’ proof read as one */
//
// D06 on the agent prefix, generated the same way as `d06-generated.test.ts`.
//
// The agent's own operations are `AGENT_SURFACE`, and each has a real positive
// control here: the queue before any pickup, a pickup of a freshly approved
// reservation, and a read, a comment, a heartbeat, a check, the capabilities read, a
// handback, a capture's claim and land (C35) and the worker's own stop under the credential that
// pickup handed out. Each is sent once
// valid, then again with every classified system-owned field, and the contract
// outcome is asserted: `FIELD_NOT_WRITABLE` naming the field, every other table
// unchanged, one refused audit row. Authority review finding 2 found the agent
// envelope never runs the classifier, so at the reviewed milestone these cells
// are red by design and stay unskipped: the correction lands in the envelope,
// and these are its regression.
//
// Every other declared operation is not the agent's to call. Those cells are
// still sent with the field and still asserted refused with nothing moved; the
// code they answer is the envelope's exclusion, and which of the two refusals
// comes first is the envelope's decision, so only "refused and unchanged" is
// asserted for them.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYSTEM_OWNED_FIELDS } from '../../packages/core-commands/src/commands/prepare.ts';
import { AGENT_SURFACE } from '../../packages/core-commands/src/commands/agent-envelope.ts';
import { COMMAND_EFFECTS, classOf } from '../../packages/core-wire/src/index.ts';
import { TOP_LEVEL_FIELDS } from './d06-cases.ts';
import {
  COMMAND_SURFACE,
  effectOperationId,
  type CommandName,
} from '../../packages/core-wire/src/surface.ts';
import {
  Tally,
  durableProbe,
  roomToApprove,
  expectUnchanged,
  lastAudit,
  probeValue,
  type Durable,
} from './d06-cases.ts';
import { createHarness, type Harness } from './role-case-harness.ts';
import { agentHold, ofThisPart } from './d06-agent-fixture.ts';
import { cellLimit, dealtInGroups, grouped, sharedWork, turnGiven } from './d06-groups.ts';
import { suitePart } from '../../scripts/db-shards.ts';
import { revisedState } from './d06-run-state.ts';
import { ownWriteBody, proposalBody } from './d06-agent-own-writes.ts';
import { c80AgentBody, c80AgentPickup } from './c80-bodies.ts';
import { c35AgentBody } from './c35-bodies.ts';
import { stepResultBody } from './d06-agent-step.ts';
import { AGENT_OPERATIONS, success } from './d06-agent-operations.ts';
import type { Answer } from './world.ts';
import { serverUrl } from './world.ts';

if (serverUrl === undefined) {
  console.warn('acceptance/d06-agent: DATABASE_URL is unset, so nothing below ran.');
}

/** A business-internal field the replay operation may take to its cloud route. */
/** Bound to the run's own task, which a person entered: only the broker finds a source business-internal (S3). */
const toneOn = (taskId: string) =>
  ({ name: 'tone', from: { recordId: taskId, key: 'title' } }) as const;
// In `AGENT_SURFACE`, not the pickup agent's: decide (j), create (API-2), the take, C35 (no
// `review`), a request to delete (#2351), which an agent credential makes as it creates,
// C57's filing (no `proposal`, refused CLIENT_MODEL_USE_OFF inside one) and its task making,
// which needs an approved request on the leased task (tests/review, #2117), and a client's
// contacts (#2644), whose delegation is the client record's, never a pickup's.
const AGENT_EXCLUDED_BY_DESIGN: ReadonlySet<CommandName> = new Set([
  ...(['task.decide', 'task.create', 'task.request_delete', 'task.take_launch'] as const),
  ...(['review.open', 'review.capture', 'review.pin_comment', 'review.propose_change'] as const),
  'review.make_change_task',
  'review.record_run_review',
  // The hold's pickup delegation carries no docs: each Docs write (#2519) and read (#2522) is excluded from it.
  ...(['docs.create_folder', 'docs.create_page', 'docs.update_page'] as const),
  ...(['docs.tree', 'docs.page'] as const),
  // #2642: a client's facts change only under a delegation for that client record; the hold's
  // pickup delegation is its task's.
  'record.update',
  // #2644: a client's contacts, reached only under a delegation minted for that client's record.
  ...(['record.create', 'record.link', 'record.unlink', 'record.set_main_contact'] as const),
  // #2715: a client's brand voice answers, read only under a delegation for that client's record.
  'questionnaire.get',
  // #2736: a client's references, read only under a delegation for that client's record.
  'reference.list',
]);
interface AgentCell {
  readonly operation: CommandName;
  readonly key: string;
}
/** With a turn, cells of one operation share their work, as d06-generated's; without, none does. */
const TURN = turnGiven();
const sameWork = (cell: AgentCell): string => cell.operation;
const CELLS_AS_LISTED: readonly AgentCell[] = AGENT_OPERATIONS.flatMap((operation) =>
  TOP_LEVEL_FIELDS.map((key) => ({ operation, key })),
);
/** With a turn, the same cells dealt so that each part's share comes group by group. */
const cells =
  TURN === undefined
    ? CELLS_AS_LISTED
    : dealtInGroups(CELLS_AS_LISTED, sameWork, TURN, suitePart(process.env['SUITE_PART']).count);
if (new Set(cells).size !== CELLS_AS_LISTED.length) throw new Error('d06-agent: a cell was lost');
const excluded = COMMAND_SURFACE.map((one) => one.name)
  .filter((name) => !AGENT_OPERATIONS.includes(name))
  .flatMap((operation) => SYSTEM_OWNED_FIELDS.map((key) => ({ operation, key })));

// eslint-disable-next-line max-lines-per-function -- one fixture, and the cells that share it
describe.skipIf(serverUrl === undefined)('D06 on the agent prefix', () => {
  let harness: Harness;
  let durable: () => Promise<Durable>;
  const hold = agentHold(() => harness);
  const tally = new Tally();
  /** The hold is C80's pickup, on a plan lease that fires nothing. */
  let planOnly = false;

  beforeAll(async () => {
    harness = await createHarness('d06a');
    await roomToApprove(harness);
    durable = await durableProbe(harness);
  }, 120_000);

  afterAll(async () => {
    try {
      await shared.finish();
    } finally {
      const form = TURN === undefined ? 'each cell alone' : `shared work, D06_TURN=${String(TURN)}`;
      console.log(`D06 form: ${form}`);
      tally.print('agent prefix');
      await harness?.close();
    }
  }, 120_000);

  /** A valid body for one agent operation, and the credential it travels with. */
  async function positive(
    name: CommandName,
  ): Promise<{ body: Record<string, unknown>; credential?: string }> {
    const operationId = randomUUID();
    if (name === 'live_correction.request') {
      // A correction is on its task's client's site (P26 low 4), so the agent
      // picks up a task the admin put under one, and names a page of that site.
      await hold.release();
      const { pickup, pageUrl } = await c80AgentPickup(harness);
      expect(pickup.code, 'the pickup a correction is asked under').toBe('ok');
      hold.track(pickup);
      planOnly = true;
      return c80AgentBody(operationId, await hold.ensureLive(), { pageUrl });
    }
    // Every other cell holds a launched lease, so C80's pickup is given back first.
    if (planOnly) await hold.release();
    planOnly = false;
    if (name === 'task.queue') return { body: { operationId } };
    if (name === 'task.pickup') {
      await hold.release();
      return { body: { operationId, reservationId: await hold.reservation() } };
    }
    if (name === 'task.handback') await hold.release();
    if (name === 'onboarding.step_result') return await stepResultBody(harness, hold, operationId);
    // A call holds 500 and spends 100 of the reservation's 3,000, so each gets
    // a lease of its own rather than draining one.
    if (name === 'model.call') await hold.release();
    const held = await hold.ensureLive();
    const credential = held.credential;
    if (name === 'session.capabilities') return { body: { operationId }, credential };
    if (name === 'task.read') return { body: { operationId, recordId: held.taskId }, credential };
    const capture = await c35AgentBody(harness, name, held, credential);
    if (capture !== undefined) return { body: { operationId, ...capture }, credential };
    if (name === 'task.comment') {
      const body = { recordId: held.taskId, body: 'the agent notes it', audience: 'internal' };
      return { body: { operationId, ...body }, credential };
    }
    const own = await ownWriteBody(harness, name, held);
    if (own !== undefined)
      return { body: { operationId, ...own.body }, credential: own.credential };
    if (name === 'task.propose') {
      return { body: { operationId, ...(await proposalBody(harness, held)) }, credential };
    }
    const state = name === 'run.revise_state' ? await revisedState(harness.world, held) : null;
    if (state !== null) return { body: { operationId, ...state }, credential };
    if (name === 'task.heartbeat' || name === 'task.dispatch') {
      return { body: { operationId, leaseId: held.leaseId, fence: held.fence }, credential };
    }
    if (name === 'task.observe') {
      // The step dispatched and its one effect applied first; both replay (T2c2).
      const lease = { leaseId: held.leaseId, fence: held.fence };
      await harness.asAgent('task.dispatch', lease, credential);
      await harness.asAgent(
        'task.comment',
        {
          operationId: effectOperationId(held.attemptId),
          recordId: held.taskId,
          body: 'the synthetic effect',
          audience: 'internal',
        },
        credential,
      );
      return { body: { operationId, ...lease, attemptId: held.attemptId }, credential };
    }
    // AW-11: the hand-over on the held lease, a purpose of its own each time;
    // the handback on a child credential handed over just before it. The
    // world has one agent login, so it is its own helper.
    const child = () => ({
      leaseId: held.leaseId,
      fence: held.fence,
      helperActorId: harness.world.agent.actorId,
      purpose: `d06_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
      collections: ['task'],
      actions: ['read'],
      expiresInSeconds: 600,
    });
    if (name === 'run.delegate_child') return { body: { operationId, ...child() }, credential };
    if (name === 'run.child_handback') {
      const handed = await harness.asAgent('run.delegate_child', child(), credential);
      expect(handed.code, 'the hand-over a handback needs').toBe('ok');
      const detail = handed.body['detail'] as Record<string, unknown>;
      return {
        body: { operationId, outcome: 'completed' },
        credential: String(detail['credential']),
      };
    }
    // A stop names a code that needs no proof in the run's records.
    const leased =
      name === 'task.check'
        ? { name: 'the agent checks', outcome: 'passed' }
        : name === 'model.call'
          ? { operation: 'model.replay_compose', fields: [toneOn(held.taskId)] }
          : name === 'run.end'
            ? { endCode: 'TOOL_REFUSED' }
            : { outcome: 'completed', report: { wrote: 'a draft' } };
    const body = { operationId, leaseId: held.leaseId, fence: held.fence, ...leased };
    return { body, credential };
  }

  async function send(
    name: CommandName,
    prepared: { body: Record<string, unknown>; credential?: string },
  ): Promise<Answer> {
    const answer = await harness.asAgent(name, prepared.body, prepared.credential);
    if (name === 'task.pickup') hold.track(answer);
    if (name === 'task.handback' && answer.code === 'ok') hold.settled();
    // A stop retires the delegation, so the next cell picks up afresh.
    if (name === 'run.end' && answer.code === 'RUN_ENDED') hold.settled();
    return answer;
  }

  type Prepared = Awaited<ReturnType<typeof positive>>;
  /** Each cell counts once, also when its group ran again. */
  const counted = new Set<AgentCell>();

  /** A valid request succeeds; then work of the same kind, prepared the same way. */
  async function open(cell: AgentCell): Promise<Prepared> {
    const control = await send(cell.operation, await positive(cell.operation));
    expect(control.code, `positive control for ${cell.operation}`).toBe(success(cell.operation));
    return await positive(cell.operation);
  }

  /** The field is refused on that work, and nothing is written. */
  async function refuse(cell: AgentCell, prepared: Prepared): Promise<void> {
    const value = probeValue(cell.key);
    const before = await durable();
    const body = { ...prepared.body, [cell.key]: value };
    const answer = await send(cell.operation, { ...prepared, body });
    const after = await durable();
    // Counted here, before the contract line, so a red cell is still a cell that ran.
    if (!counted.has(cell))
      tally.count(cell.operation, 'agent', answer.code === 'FIELD_NOT_WRITABLE');
    counted.add(cell);
    // The contract outcome. At the reviewed milestone this is the first line
    // to fail: the envelope serves the request and the answer is `ok`.
    expect(answer.code).toBe('FIELD_NOT_WRITABLE');
    expect(answer.body['names']).toStrictEqual([cell.key]);
    if (typeof value === 'string') expect(JSON.stringify(answer.body)).not.toContain(value);
    const audit = await lastAudit(harness);
    expectUnchanged(before, after, audit, {
      operation: cell.operation,
      code: 'FIELD_NOT_WRITABLE',
      door: after.doorLog - before.doorLog,
    });
    expect(after.doorLog - before.doorLog).toBeGreaterThan(0);
    // A client-data command's refused row keeps the field's name and never its value; any
    // other command keeps both.
    if (classOf(COMMAND_EFFECTS[cell.operation]) === 'client-data') {
      expect(audit['attempted']).toStrictEqual({ keys: [cell.key] });
      if (typeof value === 'string') expect(JSON.stringify(audit)).not.toContain(value);
    } else {
      expect(audit['attempted']).toStrictEqual({ [cell.key]: value });
    }
  }

  /** The refused work without the field succeeds. */
  async function close(cell: AgentCell, prepared: Prepared): Promise<void> {
    const clean = await send(cell.operation, {
      ...prepared,
      body: { ...prepared.body, operationId: randomUUID() },
    });
    expect(clean.code, 'the injected request, without the field').toBe(success(cell.operation));
  }

  /** The first form: the cell on work of its own, between two valid requests. */
  async function alone(cell: AgentCell): Promise<void> {
    const prepared = await open(cell);
    await refuse(cell, prepared);
    await close(cell, prepared);
  }

  const shared = sharedWork<AgentCell, Prepared>(
    TURN === undefined ? [] : grouped(ofThisPart(CELLS_AS_LISTED), sameWork, TURN),
    {
      open,
      // Each refusal on shared work goes under an identity of its own: a refused one replays.
      refuse: async (cell, { body, ...rest }) =>
        await refuse(cell, { ...rest, body: { ...body, operationId: randomUUID() } }),
      close,
      alone,
      proved: () => {},
      nameOf: (cell) => `${cell.operation} ${cell.key}`,
      say: (words) => console.error(`D06 agent ${words}`),
    },
  );

  it.each(ofThisPart(cells))(
    'agent $operation refuses top-level $key, and writes nothing',
    async (cell) => {
      await (TURN === undefined ? alone(cell) : shared.run(cell));
    },
    cellLimit(60_000, TURN),
  );

  it.each(ofThisPart(excluded))(
    'agent $operation, not the agent’s, refuses top-level $key and writes nothing',
    async (cell) => {
      const value = probeValue(cell.key);
      const held = await hold.ensureLive();
      const declaration = COMMAND_SURFACE.find((one) => one.name === cell.operation);
      if (declaration === undefined) throw new Error(`d06-agent: ${cell.operation} undeclared`);
      const body = { ...harness.probeBody(declaration), [cell.key]: value };
      const before = await durable();
      const answer = await harness.asAgent(cell.operation, body, held.credential);
      const after = await durable();
      const reason = AGENT_EXCLUDED_BY_DESIGN.has(cell.operation)
        ? `${cell.operation === 'task.decide' ? 'a person decides' : 'outside the purpose'}; answered ${String(answer.body['code'])}`
        : `not in AGENT_SURFACE; answered ${String(answer.body['code'])}`;
      tally.count(cell.operation, 'agent', answer.body['refused'] === true, reason);
      expect(answer.body['refused']).toBe(true);
      if (typeof value === 'string') expect(JSON.stringify(answer.body)).not.toContain(value);
      const audit = await lastAudit(harness);
      expectUnchanged(before, after, audit, {
        operation: cell.operation,
        code: String(answer.body['code']),
        door: after.doorLog - before.doorLog,
      });
      // The request was authenticated, so the door log saw it.
      expect(after.doorLog - before.doorLog).toBeGreaterThan(0);
      expect(AGENT_SURFACE.has(cell.operation)).toBe(AGENT_EXCLUDED_BY_DESIGN.has(cell.operation));
    },
    60_000,
  );
});
