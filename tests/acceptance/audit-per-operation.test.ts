// SPDX-License-Identifier: AGPL-3.0-only
//
// I13 and I08 over the whole exported surface, through the real boundary.
//
// **I13** (CONTRACT-LEDGER I13). For each of the independently pinned `COMMAND_SURFACE`
// declarations, one call that applies and one that is refused, and what each
// wrote to `audit_events` in *every* business: one row, in the caller's own,
// naming actor, command, operation, outcome and code, the request as a digest
// only. A refused call also leaves both businesses' domain tables alone. The
// refused call is R2's (`noah`, no grant: contract 8.2 case 3) on every operation; on
// the two that are his own account (C23) he is refused for naming someone. For
// the seven lease operations he names real work in his own business: an
// approved reservation, and a live lease and its fence held by ada. The agent's
// own refusals of those seven are a case of their own below. `model.call`'s
// applied row is the command's; the broker's settlement writes its own
// `model.call_dispatched` event beside it, a different command. `run.end`
// applies as the retained `RUN_ENDED`: refused in its row, its stop committed.
//
// **I08** (CONTRACT-LEDGER I08, contract 8.2 case 6). An agent's call draws on
// its approver's grant (`tasks-pickup.ts` `claim`, `delegations.ts:365-372`); once
// `grant.revoke` takes it, the next call is `DELEGATION_NARROWED`, audited.

import { clientOwnCall, isClientOwn } from './client-own-caller.ts';
import { reviewRun } from './review-run-recipe.ts';
import { sendAsAdmin } from './send-as-admin.ts';
import { randomUUID } from 'node:crypto';
import { PINNED_OPERATION_NAMES } from './operation-inventory.ts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  COMMAND_SURFACE,
  declarationOf,
  effectOperationId,
  READS,
  type CommandDeclaration,
  type CommandName,
} from '../../packages/core-wire/src/surface.ts';
import { subjectDigest } from '../../packages/core-records/src/identity/authentication-attempts.ts';
import { ADMIN_ACTIONS, ADMIN_COLLECTIONS, enrolAgent, enrolCaller } from './cast.ts';
import { PROPOSAL, childProbe } from './role-case-bodies.ts';
import {
  agentPath,
  bearer,
  call,
  personPath,
  serverUrl,
  type AgentIdentity,
  type Answer,
  type Caller,
} from './world.ts';
import { createIdentWorld, type IdentWorld, type Picked } from './ident-audit-cases.ts';
import { auditMark, auditSince, domainState, expectAudited } from './ident-audit-rows.ts';

/** One call, and what its audit row has to say about it. */
interface Cell {
  readonly send: () => Promise<Answer>;
  readonly actorId: string;
  readonly body: Record<string, unknown>;
  /** The refusal the contract expects, or null for a call that applies. */
  readonly code: string | null;
  /** A read on the person path records no operation identity (`reads/dispatch.ts:83`). */
  readonly personRead: boolean;
  /** A retained terminal refusal (`RUN_ENDED`): audited as refused, and its writes commit. */
  readonly retained?: true;
}

const READ_NAMES: ReadonlySet<CommandName> = new Set(READS);
const LEASE_WORK: readonly CommandName[] = [
  'task.pickup',
  'task.handback',
  'task.heartbeat',
  'task.dispatch',
  'task.observe',
  'task.check',
  'model.call',
];

/** A check's own fields, beside the lease it is recorded under (MP-6-1). */
const CHECK = { name: 'a check for the audit', outcome: 'passed' } as const;

/** One catalogued replay call, carrying only a field bound to the run's own task, which a person entered (S3). */
const callOn = (taskId: string) => ({
  operation: 'model.replay_compose',
  fields: [{ name: 'tone', from: { recordId: taskId, key: 'title' } }],
});

/** A domain-state digest without `handback_reports`, for I08's retained handback report. */
const besideReports = (state: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(state).map(([business, parts]) => [
      business,
      parts
        .split(';')
        .filter((part) => !part.startsWith('handback_reports='))
        .join(';'),
    ]),
  );

/**
 * What takes a person's own entries off their bell is self-scoped: noah holds
 * `preference:write` like every signed-in person, so each refusal is the item's,
 * the list's or the task's (#4055). An applied mark is not audited.
 */
const SEEN_REFUSALS: Readonly<
  Record<'inbox.seen' | 'inbox.mark_read' | 'task.mark_read', readonly [body: object, code: string]>
> = {
  'inbox.seen': [{ itemId: randomUUID() }, 'NOT_FOUND'],
  'inbox.mark_read': [{ itemIds: 'all' }, 'FIELD_VALUE_INVALID'],
  'task.mark_read': [{ recordId: randomUUID(), upTo: new Date().toISOString() }, 'NOT_FOUND'],
};

describe.skipIf(serverUrl === undefined)('I13 and I08: audit per exported operation', () => {
  let w: IdentWorld;
  const covered = { applied: new Set<string>(), refused: new Set<string>() };
  /** The operations whose refused cell was R2's, `noah` with no grant. */
  const r2 = new Set<string>();

  beforeAll(async () => {
    w = await createIdentWorld('audit_per_op');
  }, 180_000);
  afterAll(async () => {
    await w?.close();
  });

  const both = (): readonly string[] => [w.h.world.alpha, w.h.world.bravo];

  function personCell(caller: Caller, name: CommandName, body: object, code: string | null): Cell {
    const sent = { operationId: randomUUID(), ...body };
    return {
      send: () => w.person(caller, name, sent),
      actorId: caller.actorId as string,
      body: sent,
      code,
      personRead: READ_NAMES.has(name),
    };
  }

  function agentCell(
    identity: AgentIdentity,
    name: CommandName,
    body: object,
    credential: string | undefined,
    code: string | null,
  ): Cell {
    const sent = { operationId: randomUUID(), ...body };
    return {
      send: () => w.agent(identity, name, sent, credential),
      actorId: identity.actorId,
      body: sent,
      code,
      personRead: false,
    };
  }

  /** A fresh agent login, so no pickup in one cell shares a delegation with another. */
  const freshAgent = async (): Promise<AgentIdentity> =>
    await enrolAgent(w.h.world.db, w.h.world.alpha, w.h.world.ada.actorId as string);

  /** Propose and approve as `approver`, answering the reservation it holds. */
  async function reservationBy(approver: Caller, title: string): Promise<string> {
    const made = await w.person(approver, 'task.create', { fields: { title } });
    return await reservationOn(approver, made.body['recordId'], made.body['revision']);
  }

  /** Propose and approve work on a task that already exists, answering its reservation. */
  async function reservationOn(
    approver: Caller,
    recordId: unknown,
    expectedRevision: unknown,
  ): Promise<string> {
    const proposed = await w.person(approver, 'task.propose', {
      recordId,
      expectedRevision,
      ...PROPOSAL,
    });
    const gate = proposed.body['detail'] as Record<string, unknown>;
    const decided = await w.person(approver, 'task.decide', {
      gateId: gate['gateId'],
      versionId: gate['versionId'],
      decision: 'approve',
      note: 'approved for the audit proof',
    });
    const detail = decided.body['detail'] as Record<string, unknown> | undefined;
    if (decided.code !== 'ok' || detail === undefined) {
      throw new Error(`audit: decide refused ${decided.code}`);
    }
    return String(detail['reservationId']);
  }

  async function pickUpBy(approver: Caller, agent: AgentIdentity, title: string): Promise<Picked> {
    return await claimAs(agent, await reservationBy(approver, title));
  }

  /**
   * AW-08: the plan's lease fires nothing. Its work goes back for review,
   * `approver` accepts the reviewed output (the launch) and the agent picks
   * the launch up: the lease a dispatch releases the effect under, which the
   * dispatch and observe cells use; the other lease cells work under the plan's.
   */
  async function launchedBy(
    approver: Caller,
    agent: AgentIdentity,
    title: string,
  ): Promise<Picked> {
    const plan = await pickUpBy(approver, agent, title);
    const lease = { leaseId: plan.leaseId, fence: plan.fence, outcome: 'completed' };
    const back = await w.agent(
      agent,
      'task.handback',
      { ...lease, report: { wrote: 'the reviewed output' }, successor: PROPOSAL },
      plan.credential,
    );
    const handed = back.body['detail'] as Record<string, unknown> | undefined;
    if (back.code !== 'ok' || handed === undefined) {
      throw new Error(`audit: hand-back refused ${back.code}`);
    }
    const launch = await w.person(approver, 'task.decide', {
      gateId: handed['successorGateId'],
      versionId: handed['successorVersionId'],
      decision: 'approve',
      note: 'launch the reviewed output',
    });
    const detail = launch.body['detail'] as Record<string, unknown> | undefined;
    if (launch.code !== 'ok' || detail === undefined) {
      throw new Error(`audit: launch refused ${launch.code}`);
    }
    return await claimAs(agent, String(detail['reservationId']));
  }

  async function claimAs(agent: AgentIdentity, reservationId: string): Promise<Picked> {
    const picked = await w.agent(agent, 'task.pickup', { reservationId });
    const detail = picked.body['detail'] as Record<string, unknown> | undefined;
    if (picked.code !== 'ok' || detail === undefined) {
      throw new Error(`audit: pickup refused ${picked.code}`);
    }
    return {
      taskId: String(detail['taskId']),
      leaseId: String(detail['leaseId']),
      fence: Number(detail['fence']),
      delegationId: String(detail['delegationId']),
      attemptId: String(detail['attemptId']),
      credential: String(detail['credential']),
      reservationId,
    };
  }

  /**
   * task.observe's applied cell: dispatched, and its one effect applied under the
   * attempt's identity (T2c2).
   */
  async function observedCell(): Promise<Cell> {
    const ada = w.h.world.ada;
    const agent = await freshAgent();
    const p = await launchedBy(ada, agent, 'work whose effect is observed');
    const lease = { leaseId: p.leaseId, fence: p.fence };
    const marked = await w.agent(agent, 'task.dispatch', lease, p.credential);
    const effect = await w.agent(
      agent,
      'task.comment',
      {
        operationId: effectOperationId(p.attemptId),
        recordId: p.taskId,
        body: 'the synthetic effect',
        audience: 'internal',
      },
      p.credential,
    );
    if (marked.code !== 'ok' || effect.code !== 'ok') {
      throw new Error(`audit: effect refused ${marked.code} ${effect.code}`);
    }
    return agentCell(
      agent,
      'task.observe',
      { ...lease, attemptId: p.attemptId },
      p.credential,
      null,
    );
  }

  /**
   * C57 part B (#2117): ada approves a client pin's change request, and a fresh agent makes it a
   * task under its live lease on the review's own task.
   */
  async function changeTaskCell(): Promise<Cell> {
    const ada = w.h.world.ada;
    const prepared = await w.h.positiveBody(declarationOf('review.decide_change'));
    if ('exception' in prepared) throw new Error('audit: no body for review.decide_change');
    const decided = await w.person(ada, 'review.decide_change', prepared.body);
    if (decided.code !== 'ok') throw new Error(`audit: decide_change refused ${decided.code}`);
    const changeRequestId = prepared.body['changeRequestId'];
    const rows = await w.h.world.db.admin.execute<{
      readonly id: string;
      readonly revision: string;
    }>(
      `select r.id, r.revision::text as revision
         from public.review_change_requests c join public.records r on r.id = c.task_id
        where c.id = $1`,
      [changeRequestId],
    );
    const task = rows[0];
    if (task === undefined) throw new Error('audit: no review task for the change request');
    const agent = await freshAgent();
    const p = await claimAs(agent, await reservationOn(ada, task.id, Number(task.revision)));
    const body = { leaseId: p.leaseId, fence: p.fence, changeRequestId };
    return agentCell(agent, 'review.make_change_task', body, p.credential, null);
  }

  async function runReviewCell(): Promise<Cell> {
    const run = await reviewRun(w);
    return agentCell(run.agent, 'review.record_run_review', { ...run.body }, run.credential, null);
  }

  async function applied(declaration: CommandDeclaration): Promise<Cell> {
    const { name } = declaration;
    const ada = w.h.world.ada;
    switch (name) {
      case 'task.pickup': {
        const agent = await freshAgent();
        const reservationId = await reservationBy(ada, 'work an agent picks up');
        return agentCell(agent, name, { reservationId }, undefined, null);
      }
      case 'task.observe':
        return await observedCell();
      case 'task.heartbeat':
      case 'task.dispatch':
      case 'task.check':
      case 'model.call':
      case 'task.handback': {
        const agent = await freshAgent();
        const p = await (name === 'task.dispatch' ? launchedBy : pickUpBy)(ada, agent, name);
        const lease = { leaseId: p.leaseId, fence: p.fence };
        const settle = { outcome: 'completed', report: { wrote: 'a draft for the audit' } };
        const body =
          name === 'task.handback'
            ? { ...lease, ...settle }
            : name === 'task.check'
              ? { ...lease, ...CHECK }
              : name === 'model.call'
                ? { ...lease, ...callOn(p.taskId) }
                : lease;
        return agentCell(agent, name, body, p.credential, null);
      }
      case 'grant.revoke': {
        const rows = await w.h.world.db.admin.execute<{ readonly id: string }>(
          `select id from public.grants
            where business_id = $1 and subject_kind = 'person' and subject_id = $2
              and collection = 'task' and action = 'comment' and revoked_at is null`,
          [w.h.world.alpha, w.h.world.mia.personId],
        );
        return personCell(ada, name, { grantId: rows[0]?.id }, null);
      }
      case 'delegation.revoke': {
        const p = await pickUpBy(ada, await freshAgent(), 'work whose delegation is revoked');
        return personCell(ada, name, { delegationId: p.delegationId }, null);
      }
      default: {
        const prepared = await w.h.positiveBody(declaration);
        if ('exception' in prepared) throw new Error(`audit: no body for ${name}`);
        return personCell(ada, name, prepared.body, null);
      }
    }
  }

  /**
   * AW-11 on a fresh agent's own lease: the hand-over, or the handback on the
   * child credential a hand-over just gave it (its own helper).
   */
  async function childCell(name: 'run.delegate_child' | 'run.child_handback'): Promise<Cell> {
    const agent = await freshAgent();
    const p = await pickUpBy(w.h.world.ada, agent, `work for ${name}`);
    const handOver = { leaseId: p.leaseId, fence: p.fence, ...childProbe(agent.actorId) };
    if (name === 'run.delegate_child') return agentCell(agent, name, handOver, p.credential, null);
    const handed = await w.agent(agent, 'run.delegate_child', handOver, p.credential);
    const detail = handed.body['detail'] as Record<string, unknown> | undefined;
    if (handed.code !== 'ok' || detail === undefined) {
      throw new Error(`audit: hand-over refused ${handed.code}`);
    }
    return agentCell(agent, name, { outcome: 'completed' }, String(detail['credential']), null);
  }

  /**
   * The take on a fresh agent's own login, no credential and no launch named:
   * it has none open, so the take applies and answers that.
   */
  const ownTake = async (): Promise<Cell> =>
    agentCell(await freshAgent(), 'task.take_launch', {}, undefined, null);

  /**
   * The worker's own stop on a fresh agent's lease (#1623 R1), with a code that
   * needs no proof in the run's records: its applied answer is `RUN_ENDED`.
   */
  async function endedCell(): Promise<Cell> {
    const agent = await freshAgent();
    const p = await pickUpBy(w.h.world.ada, agent, 'work its worker ends');
    const body = { leaseId: p.leaseId, fence: p.fence, endCode: 'TOOL_REFUSED' };
    return { ...agentCell(agent, 'run.end', body, p.credential, 'RUN_ENDED'), retained: true };
  }

  /**
   * AW-11's two, the take and the stop on an agent's own login, and C57's task making on a
   * review's task; every other operation as `applied` builds it.
   */
  async function clientOwnCell(name: Parameters<typeof clientOwnCall>[1]): Promise<Cell> {
    const { caller, body } = await clientOwnCall(w.h.world, name);
    return personCell(caller, name, body, null);
  }

  /** Owners and admins alone (#3660, Q77): ada is a member here, and an admin for this one call. */
  function teamTimersCell(): Cell {
    const { ada } = w.h.world;
    const cell = personCell(ada, 'time.team', {}, null);
    return { ...cell, send: () => sendAsAdmin(w.h.world, ada, cell.send) };
  }

  const appliedAny = async (declaration: CommandDeclaration): Promise<Cell> =>
    declaration.name === 'run.delegate_child' || declaration.name === 'run.child_handback'
      ? await childCell(declaration.name)
      : declaration.name === 'task.take_launch'
        ? await ownTake()
        : declaration.name === 'run.end'
          ? await endedCell()
          : declaration.name === 'review.make_change_task'
            ? await changeTaskCell()
            : isClientOwn(declaration.name)
              ? await clientOwnCell(declaration.name)
              : declaration.name === 'review.record_run_review'
                ? await runReviewCell()
                : declaration.name === 'time.team'
                  ? teamTimersCell()
                  : await applied(declaration);

  /** A live lease ada holds as herself (EX-01), on work she proposed and approved. */
  async function adaLease(
    title: string,
  ): Promise<{ leaseId: string; fence: number; attemptId: string }> {
    const reservationId = await reservationBy(w.h.world.ada, title);
    const picked = await w.person(w.h.world.ada, 'task.pickup', { reservationId });
    const detail = picked.body['detail'] as Record<string, unknown> | undefined;
    if (picked.code !== 'ok' || detail === undefined) {
      throw new Error(`audit: ada's pickup refused ${picked.code}`);
    }
    return {
      leaseId: String(detail['leaseId']),
      fence: Number(detail['fence']),
      attemptId: String(detail['attemptId']),
    };
  }

  /** R2 on the caller's own account and rows asks no grant: each is refused for what it names. */
  function refusedOwn(name: CommandName): Cell | undefined {
    const noah = w.h.world.noah;
    switch (name) {
      case 'session.person':
      case 'session.portal':
      case 'session.end':
        // His own account (C23) needs no grant, so what he is refused for is
        // aiming it at something: a record id, which neither takes.
        return personCell(noah, name, { recordId: w.h.alphaTask.id }, 'COMMAND_BODY_INVALID');
      case 'preference.save':
        // Self-scoped: noah may save his own key, so the refusal is the
        // value's. A refused save is audited; an applied one is not (CS-2.8,
        // below).
        return personCell(
          noah,
          name,
          { preference: 'appearance', value: 'sepia' },
          'FIELD_VALUE_INVALID',
        );
      case 'preference.dismiss_tip':
        // As the save: his own row, so the refusal is the tip's shape (MP-2-11).
        return personCell(
          noah,
          name,
          { page: 'agency:inbox', tip: 'Not A Tip', version: 1 },
          'FIELD_VALUE_INVALID',
        );
      case 'inbox.seen':
      case 'inbox.mark_read':
      case 'task.mark_read':
        return personCell(noah, name, ...SEEN_REFUSALS[name]);
      case 'chat.mark_read':
        // C71-D: the reader's own marker, no grant asked; a conversation noah is
        // not in is NOT_FOUND, audited although an applied move is not (CS-7.25).
        return personCell(
          noah,
          name,
          { conversationId: randomUUID(), upTo: new Date().toISOString() },
          'NOT_FOUND',
        );
      case 'notifications.set_channel':
        // Self-scoped too (INB-1e): the refusal is the setting's. In-app is
        // always on, so switching it off is refused.
        return personCell(noah, name, { channel: 'in_app', mode: 'off' }, 'FIELD_VALUE_INVALID');
      default:
        return undefined;
    }
  }

  /** C71-G: a group noah is not in is NOT_FOUND, asked before any grant. */
  function refusedOwnGroup(name: CommandName): Cell | undefined {
    if (name !== 'chat.rename_group' && name !== 'chat.change_members' && name !== 'chat.leave') {
      return undefined;
    }
    const operands = {
      'chat.rename_group': { name: 'his' },
      'chat.change_members': { add: [randomUUID()] },
    };
    const body = { conversationId: randomUUID(), ...(operands as Record<string, object>)[name] };
    return personCell(w.h.world.noah, name, body, 'NOT_FOUND');
  }

  /** Assign to AI: noah's own agents ask no grant, so each is refused for what it names. */
  function refusedOwnAgent(name: CommandName): Cell | undefined {
    const noah = w.h.world.noah;
    if (name === 'agent.create')
      return personCell(noah, name, { name: ' ' }, 'FIELD_VALUE_INVALID');
    if (name === 'agent.rename') {
      return personCell(noah, name, { agentId: randomUUID(), name: 'his' }, 'NOT_FOUND');
    }
    if (name === 'agent.mine') {
      return personCell(noah, name, { recordId: w.h.alphaTask.id }, 'COMMAND_BODY_INVALID');
    }
    return undefined;
  }

  async function refusedRunReview(): Promise<Cell> {
    const run = await reviewRun(w);
    return personCell(
      w.h.world.noah,
      'review.record_run_review',
      { ...run.body },
      'SCOPE_NOT_GRANTED',
    );
  }

  function refusedBody(declaration: CommandDeclaration): object {
    // Preview rolls back audit too; exercise a refused apply attempt here.
    if (declaration.name === 'client.import') {
      return { row: { name: 'Example refused import' }, apply: true };
    }
    const { operationId: _identity, ...probe } = w.h.probeBody(declaration);
    return probe;
  }

  async function refused(declaration: CommandDeclaration): Promise<Cell> {
    const { name } = declaration;
    const noah = w.h.world.noah;
    const own = refusedOwn(name) ?? refusedOwnGroup(name) ?? refusedOwnAgent(name);
    if (own !== undefined) return own;
    if (name === 'review.record_run_review') return await refusedRunReview();
    switch (name) {
      // R2 against work that exists and would admit its owner, so the refusal
      // is authority's and not a missing reservation's or a stranger's lease.
      case 'task.pickup': {
        const reservationId = await reservationBy(w.h.world.ada, 'work noah may not pick up');
        return personCell(noah, name, { reservationId }, 'SCOPE_NOT_GRANTED');
      }
      case 'task.heartbeat':
      case 'task.dispatch':
      case 'task.observe':
      case 'task.check':
      case 'model.call':
      case 'task.handback': {
        const lease = await adaLease(`ada's lease noah may not ${name}`);
        const settle = { outcome: 'completed', report: { wrote: 'a refused draft' } };
        const body =
          name === 'task.handback'
            ? { ...lease, ...settle }
            : name === 'task.observe'
              ? { ...lease, attemptId: lease.attemptId }
              : name === 'task.check'
                ? { leaseId: lease.leaseId, fence: lease.fence, ...CHECK }
                : name === 'model.call'
                  ? { leaseId: lease.leaseId, fence: lease.fence, ...callOn(randomUUID()) }
                  : { leaseId: lease.leaseId, fence: lease.fence };
        return personCell(noah, name, body, 'SCOPE_NOT_GRANTED');
      }
      case 'review.make_change_task': {
        // C57 part B: ada's live lease, so the refusal is authority's and not a stranger's lease.
        const lease = await adaLease(`ada's lease noah may not ${name}`);
        const body = { leaseId: lease.leaseId, fence: lease.fence, changeRequestId: randomUUID() };
        return personCell(noah, name, body, 'SCOPE_NOT_GRANTED');
      }
      default: {
        // `session.capabilities` included: contract 8.2 case 3 names every
        // endpoint, and the root's routing (ROOT-REVIEW-74d583c-ROUTING) says
        // the membership-only answer is to be repaired, not waived.
        const code = name === 'client.ai_permission' ? 'NOT_FOUND' : 'SCOPE_NOT_GRANTED';
        return personCell(noah, name, refusedBody(declaration), code);
      }
    }
  }

  /** The agent's own refusal of a lease operation: a claim it cannot make, a lease not its own. */
  async function refusedAgent(name: CommandName): Promise<Cell> {
    switch (name) {
      case 'task.pickup':
        return agentCell(
          await freshAgent(),
          name,
          { reservationId: randomUUID() },
          undefined,
          'RESERVATION_NOT_CLAIMABLE',
        );
      case 'task.heartbeat':
      case 'task.dispatch':
      case 'task.observe':
      case 'task.check':
      case 'model.call':
      case 'task.handback': {
        const agent = await freshAgent();
        const p = await pickUpBy(w.h.world.ada, agent, `work refused ${name}`);
        const lease = { leaseId: randomUUID(), fence: p.fence };
        const settle = { outcome: 'completed', report: { wrote: 'a refused draft' } };
        const body =
          name === 'task.handback'
            ? { ...lease, ...settle }
            : name === 'task.observe'
              ? { ...lease, attemptId: p.attemptId }
              : name === 'task.check'
                ? { ...lease, ...CHECK }
                : name === 'model.call'
                  ? { ...lease, ...callOn(p.taskId) }
                  : lease;
        return agentCell(agent, name, body, p.credential, 'LEASE_NOT_OWNED');
      }
      default:
        throw new Error(`audit: ${name} is not lease work`);
    }
  }

  /** Send one cell and answer every way it departs from I13, or nothing. */
  async function check(label: string, name: CommandName, cell: Cell): Promise<readonly string[]> {
    const problems: string[] = [];
    const before =
      cell.code === null || cell.retained === true ? undefined : await domainState(w.h, both());
    const mark = await auditMark(w.h);
    const answer = await cell.send();
    const rows = await auditSince(w.h, mark);
    const attempt = (what: string, run: () => void): void => {
      try {
        run();
      } catch (error) {
        problems.push(`${label} ${what}: ${(error as Error).message.split('\n')[0]}`);
      }
    };
    attempt('answer', () => {
      expect(answer.code, JSON.stringify(answer.body).slice(0, 200)).toBe(cell.code ?? 'ok');
    });
    attempt('audit', () => {
      // A person's own preference is saved and read, not audited (CS-2.8): an
      // applied call joins no chain, in any business.
      if (cell.code === null && declarationOf(name).audited === false) {
        expect(rows).toStrictEqual([]);
        return;
      }
      expectAudited(label, rows, {
        businessId: w.h.world.alpha,
        actorId: cell.actorId,
        command: name,
        operationId: cell.personRead ? null : String(cell.body['operationId']),
        outcome: cell.code === null ? 'applied' : 'refused',
        refusalCode: cell.code,
        body: cell.body,
      });
    });
    if (before !== undefined) {
      const after = await domainState(w.h, both());
      attempt('state', () => {
        expect(after).toStrictEqual(before);
      });
    }
    return problems;
  }

  for (const [way, cellOf, title] of [
    ['applied', appliedAny, 'audits one applied call of every operation, own tenant, digest only'],
    ['refused', refused, 'audits one refused call of every operation with no domain effect'],
  ] as const) {
    // Each operation gets its own budget; calls stay serial on the shared audit chain.
    it.each(COMMAND_SURFACE)(
      `${title}: $name`,
      { concurrent: false, timeout: 30_000 },
      async (declaration) => {
        const cell = await cellOf(declaration);
        const problems = await check(`${way} ${declaration.name}`, declaration.name, cell);
        covered[way].add(declaration.name);
        if (way === 'refused' && cell.actorId === w.h.world.noah.actorId) {
          r2.add(declaration.name);
        }
        expect(problems).toStrictEqual([]);
      },
    );
  }

  it('covered every independently pinned operation both ways', () => {
    const names = COMMAND_SURFACE.map((declaration) => declaration.name).toSorted();
    expect(names).toStrictEqual(PINNED_OPERATION_NAMES);
    expect([...covered.applied].toSorted()).toStrictEqual(names);
    expect([...covered.refused].toSorted()).toStrictEqual(names);
    // R2 (`noah`, no grant) is the refused caller on every operation.
    expect([...r2].toSorted()).toStrictEqual(names);
  });

  it('audits the agent-path refusal of the six lease operations', async () => {
    const problems: string[] = [];
    for (const name of LEASE_WORK) {
      // eslint-disable-next-line no-await-in-loop -- one operation at a time; the chain is shared
      const cell = await refusedAgent(name);
      // eslint-disable-next-line no-await-in-loop
      problems.push(...(await check(`agent ${name} (${String(cell.code)})`, name, cell)));
    }
    expect(problems).toStrictEqual([]);
  }, 120_000);

  it('audits the person-path refusal of the six lease operations', async () => {
    // PERSON-WORK serves these to a person (4f93f9a). A handback carries the
    // outcome it validates first (`tasks-handback.ts` `settle`), so the refusal
    // is the lease's. Whatever it answers, I13 wants the attempt recorded.
    const problems: string[] = [];
    for (const name of LEASE_WORK) {
      const lease = { leaseId: randomUUID(), fence: 1 };
      const pick: Record<string, unknown> =
        name === 'task.pickup'
          ? { reservationId: randomUUID() }
          : {
              ...lease,
              ...(name === 'task.handback' && { outcome: 'completed', report: {} }),
              ...(name === 'model.call' && callOn(randomUUID())),
            };
      /* eslint-disable no-await-in-loop -- a first call learns the code, a distinct second is checked */
      const seen = await w.person(w.h.world.ada, name, pick);
      expect(seen.code, name).not.toBe('ok');
      const cell = personCell(w.h.world.ada, name, pick, seen.code);
      problems.push(...(await check(`person ${name} (${seen.code})`, name, cell)));
      /* eslint-enable no-await-in-loop */
    }
    expect(problems).toStrictEqual([]);
  }, 120_000);

  it('records a body that is not an object as one admission refusal, on both prefixes', async () => {
    // Root ruling 4: no domain actor exists yet, so the attempt owner records it
    // (`recordBodyRefusal`, `identity/authentication-attempts.ts`), subject digest
    // only, and no `audit_events` row carries an invented actor.
    const world = w.h.world;
    const attempts = async (): Promise<readonly Record<string, unknown>[]> =>
      await world.db.admin.execute('select * from public.authentication_attempts order by id');
    for (const [owner, path, who] of [
      ['person_login', personPath('alpha', '/task/create'), world.ada],
      ['agent_login', agentPath('alpha', '/task/queue'), world.agent],
    ] as const) {
      /* eslint-disable no-await-in-loop -- each prefix against its own before and after */
      const before = await attempts();
      const mark = await auditMark(w.h);
      const state = await domainState(w.h, both());
      const answer = await call(world.api, path, ['not', 'an', 'object'], bearer(who.token));
      const known = new Set(before.map((row) => row['id']));
      const added = (await attempts()).filter((row) => !known.has(row['id']));
      expect(answer.code, owner).toBe('COMMAND_BODY_INVALID');
      expect(await auditSince(w.h, mark), `${owner}: audit_events`).toStrictEqual([]);
      expect(await domainState(w.h, both()), owner).toStrictEqual(state);
      /* eslint-enable no-await-in-loop */
      expect(
        added.map(({ id: _id, at: _at, ...row }) => row),
        `${owner}: authentication_attempts`,
      ).toStrictEqual([
        {
          business_id: world.alpha,
          owner,
          provider: who.presented.provider,
          subject_digest: subjectDigest(who.presented),
          outcome: 'refused',
          refusal_code: 'COMMAND_BODY_INVALID',
          login_id: null,
          actor_id: null,
          person_id: null,
          // C58: a refused attempt names no session.
          session_id: null,
        },
      ]);
    }
  }, 60_000);

  describe('I08: the agent narrows with its approving person', () => {
    const CASES: readonly (readonly [CommandName, string])[] = [
      ['task.read', 'read'],
      ['task.comment', 'comment'],
      ['task.heartbeat', 'write'],
      ['task.check', 'write'],
      ['task.handback', 'write'],
    ];

    for (const [name, action] of CASES) {
      it(`${name} refuses DELEGATION_NARROWED once task:${action} is revoked`, async () => {
        const world = w.h.world;
        const approver = await enrolCaller(world.db, world.alpha, 'alpha', 'ivy', {
          membership: true,
          actions: ADMIN_ACTIONS,
          collections: ADMIN_COLLECTIONS,
        });
        const agent = await freshAgent();
        const p = await pickUpBy(approver, agent, `work narrowed on ${name}`);
        const lease = { leaseId: p.leaseId, fence: p.fence };
        const bodies: Partial<Record<CommandName, Record<string, unknown>>> = {
          'task.read': { recordId: p.taskId },
          'task.comment': {
            recordId: p.taskId,
            body: 'the agent writes a note',
            audience: 'internal',
          },
          'task.heartbeat': lease,
          'task.check': { ...lease, name: 'a narrowed check', outcome: 'passed' },
        };
        const bodyFor = (): Record<string, unknown> =>
          bodies[name] ?? { ...lease, outcome: 'completed', report: { wrote: 'a narrowed draft' } };

        // The control: the same authority, still held, admits the agent.
        const controlName = name === 'task.handback' ? 'task.heartbeat' : name;
        const controlBody = name === 'task.handback' ? lease : bodyFor();
        const control = await w.agent(agent, controlName, controlBody, p.credential);
        expect(control.code, `control ${controlName}`).toBe('ok');

        const grants = await world.db.admin.execute<{ readonly id: string }>(
          `select id from public.grants
            where business_id = $1 and subject_kind = 'person' and subject_id = $2
              and collection = 'task' and action = $3 and revoked_at is null`,
          [world.alpha, approver.personId, action],
        );
        expect(grants.length).toBeGreaterThan(0);
        for (const grant of grants) {
          // eslint-disable-next-line no-await-in-loop -- through the owning route, one at a time
          const revoked = await w.person(world.ada, 'grant.revoke', { grantId: grant.id });
          expect(revoked.code, 'grant.revoke').toBe('ok');
        }

        // Green since 3b8daf3: authority loss revokes the delegation with
        // `revocation_cause` authority_lost (0023), and `resolveDelegation`
        // answers that cause DELEGATION_NARROWED, case 6's code, for every
        // route here, heartbeat and handback included. Only the handback's
        // report is kept, below.
        const cell = agentCell(agent, name, bodyFor(), p.credential, 'DELEGATION_NARROWED');
        if (name !== 'task.handback') {
          expect(await check(`narrowed ${name}`, name, cell)).toStrictEqual([]);
          return;
        }

        // A handback carrying a report is T4 line 76's historical intake
        // (ROOT-NARROWED-REPORT-RULING): the same refusal and audit, one
        // unaccepted report appended, and every other table unchanged.
        const before = await domainState(w.h, both());
        const mark = await auditMark(w.h);
        const answer = await cell.send();
        expect(answer.code, JSON.stringify(answer.body).slice(0, 200)).toBe('DELEGATION_NARROWED');
        expectAudited(`narrowed ${name}`, await auditSince(w.h, mark), {
          businessId: world.alpha,
          actorId: cell.actorId,
          command: name,
          operationId: String(cell.body['operationId']),
          outcome: 'refused',
          refusalCode: 'DELEGATION_NARROWED',
          body: cell.body,
        });
        expect(besideReports(await domainState(w.h, both()))).toStrictEqual(besideReports(before));
        const kept = await world.db.admin.execute<{
          readonly disposition: string;
          readonly refusal_code: string;
        }>(`select disposition, refusal_code from public.handback_reports where lease_id = $1`, [
          p.leaseId,
        ]);
        expect(kept.map((row) => [row.disposition, row.refusal_code])).toStrictEqual([
          ['retained', 'DELEGATION_NARROWED'],
        ]);
      }, 120_000);
    }
  });
});
