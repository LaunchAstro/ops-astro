// SPDX-License-Identifier: AGPL-3.0-only
//
// Raising (INB-1b). The command that makes a transition raises its items in
// its own transaction, so an item exists exactly when its transition
// committed and a refused or rolled-back one leaves none. No worker, sweep or
// recovery pass calls into this module.
//
// Each recipient comes from a fact the transition already holds: decide
// grants on the task for a decision, the person who authorised the lease for
// a settled run (and the task's assignee when an agent is stuck), the new
// assignee, the people a comment names, the task's managers for a quarantined
// hold (an incident). Nobody is told of their own assignment or mention. A
// decision goes to every holder, the proposer included, because authority
// and not authorship decides who owes it, and a decision a person is
// responsible for is never switched off, but the task's assignee, and the
// person whose agent holds it, are owed none: four eyes (T2g) refuses their
// decision (`assignedPeople`). Mentions are `mentions.ts`.

import { grantHolders } from '../authority/grant-reach.ts';
import { assignedPeople } from '../tasks/assignee.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { withdrawEndedGates } from './clear.ts';
import { raiseInboxItem } from './items.ts';

/** The task's person assignee, read in the raising transaction; null when unassigned. */
async function assigneeOf(tx: TenantQuery, taskId: string): Promise<string | null> {
  const rows = await tx.query<{ readonly assignee: string | null }>(
    `select uuid_2 as assignee from public.records where business_id = $1 and id = $2`,
    [tx.businessId, taskId],
  );
  return rows[0]?.assignee ?? null;
}

/** One person's decision item on a gate of the task. */
async function raiseGateItem(
  tx: TenantQuery,
  person: string,
  taskId: string,
  gateId: string,
): Promise<void> {
  await raiseInboxItem(tx, {
    recipientPersonId: person,
    subjectRecordId: taskId,
    reason: 'decision',
    fact: { kind: 'gate', id: gateId },
  });
}

/**
 * A new pending gate. The task's superseded or ended gates have their open
 * items withdrawn (`clear.ts`), then every person holding `task:decide` on the
 * task (the key and scope the decision itself checks), those it is assigned
 * to aside, is raised one item on the new gate.
 */
export async function raiseDecision(
  tx: TenantQuery,
  gate: { readonly taskId: string; readonly gateId: string },
): Promise<void> {
  await withdrawEndedGates(tx, gate.taskId);
  const holders = await grantHolders(tx, {
    collection: 'task',
    action: 'decide',
    scope: { kind: 'record', id: gate.taskId },
  });
  const assigned = await assignedPeople(tx, gate.taskId, gate.gateId);
  for (const person of holders.filter((holder) => !assigned.includes(holder))) {
    // oxlint-disable-next-line no-await-in-loop
    await raiseGateItem(tx, person, gate.taskId, gate.gateId);
  }
}

/**
 * An escalated gate (T3a). Escalating decides nothing, and from then on only a
 * holder of `task:decide` across the business decides the gate, so an open
 * item on it held by anyone else is withdrawn (they can no longer act on it)
 * and every such holder, the recipient among them while they still hold it,
 * is raised one if they had none: one granted the role after the gate was
 * raised is owed it too. Those the task is assigned to are no deciders of it
 * (four eyes), so theirs is withdrawn and none is raised. Only items about the
 * gate's own task move: one whose pointer names the gate but whose subject is
 * another task is not this gate's.
 */
export async function raiseEscalation(
  tx: TenantQuery,
  escalated: { readonly gateId: string; readonly recipientPersonId: string },
): Promise<void> {
  const gates = await tx.query<{ readonly taskId: string }>(
    `select l.task_id as "taskId"
       from public.gates g
       join public.proposal_lineages l on l.business_id = g.business_id and l.id = g.lineage_id
      where g.business_id = $1 and g.id = $2`,
    [tx.businessId, escalated.gateId],
  );
  const taskId = gates[0]?.taskId;
  if (taskId === undefined) throw new Error('raiseEscalation: the escalated gate is not here');
  const assigned = await assignedPeople(tx, taskId, escalated.gateId);
  const deciders = await grantHolders(tx, {
    collection: 'task',
    action: 'decide',
    scope: { kind: 'business', id: null },
  });
  await tx.query(
    `update public.inbox_items set work_state = 'withdrawn', closed_at = now()
      where business_id = $1 and reason = 'decision' and fact_kind = 'gate' and fact_id = $2
        and subject_record_id = $3 and work_state = 'open'
        and recipient_person_id <> all($4::uuid[])`,
    [tx.businessId, escalated.gateId, taskId, deciders.filter((p) => !assigned.includes(p))],
  );
  // Current holders only: the stored recipient alone is owed nothing (#1162).
  const owed = new Set(deciders);
  for (const person of assigned) owed.delete(person);
  for (const person of owed) {
    // oxlint-disable-next-line no-await-in-loop
    await raiseGateItem(tx, person, taskId, escalated.gateId);
  }
}

/**
 * A lease's run as its launcher, the person who authorised the lease, is told
 * of it. A completed run finished and owes nothing. A failed one, or one held
 * as an unknown liability that only a person can resolve (T2d), is waiting on
 * their move: restart, cancel, or record the outcome. A stuck agent (AW-09)
 * tells the task's assignee too, with the same waiting item: a pointer that
 * grants nothing, so the output stays theirs to see and never theirs to decide
 * (four eyes). An assignee who launched the run is recorded once, as the
 * launcher. A dropped one raises nothing: unmarked work comes back by itself
 * and marked work waits on the reconciliation pass, while the outage report
 * tells a person (T3e). Answers the lease's task.
 */
export async function raiseRunSettled(
  tx: TenantQuery,
  settled: {
    readonly leaseId: string;
    readonly outcome: 'completed' | 'failed' | 'dropped' | 'liability_unknown';
  },
): Promise<string> {
  const rows = await tx.query<{
    readonly taskId: string;
    readonly runId: string;
    readonly launcher: string;
    readonly agent: boolean;
  }>(
    `select task_id as "taskId", run_id as "runId", authorised_by_person_id as launcher,
            delegation_id is not null as agent
       from public.leases where business_id = $1 and id = $2`,
    [tx.businessId, settled.leaseId],
  );
  const lease = rows[0];
  if (lease === undefined) throw new Error('raiseRunSettled: the settled lease is not here');
  if (settled.outcome === 'dropped') return lease.taskId;
  const reason = settled.outcome === 'completed' ? 'run_finished' : 'waiting_run';
  const told = [lease.launcher];
  if (reason === 'waiting_run' && lease.agent) {
    const assignee = await assigneeOf(tx, lease.taskId);
    if (assignee !== null && assignee !== lease.launcher) told.push(assignee);
  }
  for (const person of told) {
    // oxlint-disable-next-line no-await-in-loop
    await raiseInboxItem(tx, {
      recipientPersonId: person,
      subjectRecordId: lease.taskId,
      reason,
      fact: { kind: 'planned_run', id: lease.runId },
    });
  }
  return lease.taskId;
}

const BUSINESS = { kind: 'business', id: null } as const;

/** The person's newest decision item on the gate, reopened if it is withdrawn and none is open. */
const REOPEN = `update public.inbox_items set work_state = 'open', closed_at = null
  where business_id = $1 and work_state = 'withdrawn'
    and id = (select w.id from public.inbox_items w
               where w.business_id = $1 and w.recipient_person_id = $2
                 and w.subject_record_id = $3 and w.reason = 'decision'
                 and w.fact_kind = 'gate' and w.fact_id = $4
               order by w.work_state = 'open' desc, w.closed_at desc limit 1)`;

/**
 * An assignment written. Whoever held the open assignment item and is no
 * longer the assignee has it withdrawn; the new assignee is raised one,
 * unless they assigned themselves or it was theirs already. Four eyes: the open decision items on the
 * task of those it now refuses every gate (`assignedPeople`) withdraw, and
 * everyone else who decides a pending gate on it now (as `raiseDecision` and
 * `raiseEscalation` ask) holds an open one, a former assignee's withdrawn
 * one reopened. Under the task row this write holds,
 * which a decision locks too.
 */
export async function raiseAssignment(
  tx: TenantQuery,
  change: {
    readonly taskId: string;
    readonly assignee: string | null;
    /** The assignee stored before this write: naming the same person again tells them nothing (#4070). */
    readonly before: unknown;
    readonly by: string;
  },
): Promise<void> {
  const assigned = await assignedPeople(tx, change.taskId);
  await tx.query(
    `update public.inbox_items set work_state = 'withdrawn', closed_at = now()
      where business_id = $1 and subject_record_id = $2 and work_state = 'open'
        and ((reason = 'assignment' and recipient_person_id is distinct from $3::uuid)
          or (reason = 'decision' and recipient_person_id = any($4::uuid[])))`,
    [tx.businessId, change.taskId, change.assignee, assigned],
  );
  const gates = await tx.query<{ readonly id: string; readonly to: string | null }>(
    `select g.id, g.escalated_to_person_id as "to" from public.gates g
       join public.proposal_lineages l on l.business_id = g.business_id and l.id = g.lineage_id
      where g.business_id = $1 and l.task_id = $2 and g.state = 'pending' and l.state = 'live'`,
    [tx.businessId, change.taskId],
  );
  for (const gate of gates) {
    const scope = gate.to === null ? { kind: 'record' as const, id: change.taskId } : BUSINESS;
    // oxlint-disable-next-line no-await-in-loop
    const holders = await grantHolders(tx, { collection: 'task', action: 'decide', scope });
    // oxlint-disable-next-line no-await-in-loop
    const refused = await assignedPeople(tx, change.taskId, gate.id);
    for (const person of new Set(holders)) {
      if (refused.includes(person)) continue;
      // oxlint-disable-next-line no-await-in-loop
      await tx.query(REOPEN, [tx.businessId, person, change.taskId, gate.id]);
      // oxlint-disable-next-line no-await-in-loop
      await raiseGateItem(tx, person, change.taskId, gate.id);
    }
  }
  if (change.assignee === null || change.assignee === change.by) return;
  if (change.assignee === change.before) return;
  await raiseInboxItem(tx, {
    recipientPersonId: change.assignee,
    subjectRecordId: change.taskId,
    reason: 'assignment',
    fact: { kind: 'record', id: change.taskId },
  });
}

/**
 * An incident (CS-16.8): a hold a transition classified `quarantined`. Its
 * attempt carries a dispatch marker or an observation, so what the work did is
 * unknown and its full hold stays retained until a person reconciles it.
 * Cancel, revocation and handback each classify holds in their own
 * transaction and pass them all here; everyone holding `task:manage` on the
 * task is raised one item on the quarantined run.
 */
export async function raiseIncident(
  tx: TenantQuery,
  classified: readonly { readonly reservationId: string; readonly state: string }[],
): Promise<void> {
  const quarantined = classified.filter((hold) => hold.state === 'quarantined');
  if (quarantined.length === 0) return;
  const runs = await tx.query<{ readonly taskId: string; readonly runId: string }>(
    `select distinct p.task_id as "taskId", p.id as "runId"
       from public.reservations r
       join public.planned_runs p on p.business_id = r.business_id and p.id = r.run_id
      where r.business_id = $1 and r.id = any($2::uuid[])`,
    [tx.businessId, quarantined.map((hold) => hold.reservationId)],
  );
  for (const run of runs) {
    // oxlint-disable-next-line no-await-in-loop
    const holders = await grantHolders(tx, {
      collection: 'task',
      action: 'manage',
      scope: { kind: 'record', id: run.taskId },
    });
    for (const person of holders) {
      // oxlint-disable-next-line no-await-in-loop
      await raiseInboxItem(tx, {
        recipientPersonId: person,
        subjectRecordId: run.taskId,
        reason: 'incident',
        fact: { kind: 'planned_run', id: run.runId },
      });
    }
  }
}
