// SPDX-License-Identifier: AGPL-3.0-only
//
// The budget wait (AW-05): the approved ceiling is the stop. When a call's
// priced maximum does not fit in what the run's reservation has left, the
// reserve refuses it and, in the same transaction, the run stops and asks.
//
// Under the reserve's locks, in the contract's order: the envelope, the run's task,
// the run, the lease, the delegation and the reservation (`broker-reserve.ts`). So two
// calls on one run reaching the ceiling at once ask once: the second waits on
// the run and then finds its lease over.
//
// One transition (S2, #438): the reserve's stop and pickup's stop at a spent
// hold (`core-runtime/src/budget-stop.ts`) both call `stopAtBudget`, so a run
// ends the same way whichever path saw the final unanswered ask.
//
// - The ask records the ceiling (the reservation's hold), the spend to date
//   (what the reservation has committed), the currency, and the decision that
//   approved the plan, so the question can be put in the terms approved. Its
//   place in the conversation where the plan was approved is AW-04's origin.
// - The rows are the persisted count. A run asks three times at most, and the
//   third ask is the consolidated decision (execution decisions 15.2). A stop
//   after it raises no fourth ask: the run ends (`cancelled`) and a person is
//   told on the task (`awaiting_person`, `needs_approval`).
// - Either way the lease ends and its delegation is retired, so nothing can
//   spend, and the attempt's outcome is `budget_wait / BUDGET_UNAVAILABLE`
//   (`broker-stop.ts`). A waiting run's reservation stays held: the approved ceiling is
//   reserved for the person's answer, and restart recovery leaves a waiting
//   run's hold alone (`core-runtime/src/recovery/classifier.ts`). An ended
//   run returns its unused stopped hold immediately, unless an unresolved
//   effect needs it kept for observation or a person's outcome.
// - The run is `waiting_budget`. Migration 0087 lets nothing take it out of
//   the wait; 0088 lets only a person's answer to the latest ask do so
//   (`core-runtime/src/budget-answer.ts`).

import { randomUUID } from 'node:crypto';
import { isUuid, raiseAlert, type TenantQuery } from '../../core-records/src/index.ts';
import type { Facts } from './broker-facts.ts';
import type { ModelCallRequest } from './broker-types.ts';
import { retireAttempt } from './broker-stop.ts';
import { COMMITTED } from './broker-committed.ts';
import { giveBackReleased } from './broker-give-back.ts';

/** Reserve's envelope before its facts; malformed identities reach no SQL. */
export async function lockBudgetEnvelope(
  tx: TenantQuery,
  request: Pick<ModelCallRequest, 'leaseId' | 'stepId' | 'fence'>,
): Promise<boolean> {
  if (!isUuid(request.leaseId) || !isUuid(request.stepId) || !Number.isSafeInteger(request.fence)) {
    return false;
  }
  // A final budget stop can close this hold. Take its envelope before the task,
  // lease and reservation, in the same order as settlement and pickup.
  await tx.query(
    `select 1 from public.leases l
       join public.reservations r on r.business_id = l.business_id and r.id = l.reservation_id
       join public.task_envelopes e on e.business_id = r.business_id and e.id = r.envelope_id
      where l.business_id = $1 and l.id = $2 for update of e`,
    [tx.businessId, request.leaseId],
  );
  return true;
}

/** The most asks one run may raise; the last is the consolidated decision. */
export const MAX_BUDGET_ASKS = 3;

/** What the reserve knows of the stop, from rows it holds locked. */
export interface BudgetStop {
  readonly runId: string;
  readonly leaseId: string;
  readonly delegationId: string | null;
  readonly reservationId: string;
  readonly versionId: string;
  readonly ceilingMinor: number;
  readonly spentMinor: number;
}

/** What the stop came to: the run waits on its ask, or its last ask was spent and it ended. */
export type BudgetStopped =
  | { readonly kind: 'waiting'; readonly askNumber: number; readonly consolidated: boolean }
  | { readonly kind: 'last_ask_exhausted' };

/**
 * The one budget-exhaustion transition, for the reserve and pickup alike. Under
 * the caller's locks on the envelope, the run's task, the run, the lease,
 * the delegation and the reservation. The lease ends and its delegation is retired; within the
 * bound the run asks and waits, and past its consolidated ask it ends and a
 * person is told on the task.
 */
export async function stopAtBudget(tx: TenantQuery, stop: BudgetStop): Promise<BudgetStopped> {
  const [asked] = await tx.query<{ n: number }>(
    `select count(*)::int as n from public.budget_asks where business_id = $1 and run_id = $2`,
    [tx.businessId, stop.runId],
  );
  const askNumber = (asked?.n ?? 0) + 1;
  const asks = askNumber <= MAX_BUDGET_ASKS;
  const consolidated = askNumber === MAX_BUDGET_ASKS;
  if (asks) await insertAsk(tx, stop, askNumber, consolidated);
  // Both ends record the attempt's outcome here (#1623 R1): a stop past the
  // last ask ends the run, but the attempt stopped at its budget all the same.
  await retireAttempt(tx, stop, 'BUDGET_UNAVAILABLE');
  if (asks) {
    await tx.query(
      `update public.planned_runs set state = 'waiting_budget'
        where business_id = $1 and id = $2 and state = 'claimed'`,
      [tx.businessId, stop.runId],
    );
    return { kind: 'waiting', askNumber, consolidated };
  }
  await endHold(tx, stop);
  const [run] = await tx.query<{ readonly task_id: string }>(
    `update public.planned_runs set state = 'cancelled'
      where business_id = $1 and id = $2 returning task_id`,
    [tx.businessId, stop.runId],
  );
  if (run === undefined) throw new Error('budget stop: the stopped run is gone');
  await raiseAlert(tx, {
    taskId: run.task_id,
    causeId: stop.reservationId,
    raised: { kind: 'awaiting_person', waitingReason: 'needs_approval' },
  });
  return { kind: 'last_ask_exhausted' };
}

/**
 * End the stopped hold after retiring its lease and releasing unsent calls.
 * A marked, observed or unknown effect keeps its hold for a person's outcome.
 * Top-up pickups replace their reservation, so this held row has no counted top-up spend.
 * A positive spend with no open call settles as actual, as recovery would.
 * Open calls count at their maximum and give back the difference when they settle.
 * The caller holds the envelope before the lease and reservation.
 */
async function endHold(tx: TenantQuery, stop: BudgetStop): Promise<void> {
  const [ended] = await tx.query<{ readonly unsent: string[] | null }>(
    `with counted as (
       select coalesce(sum(${COMMITTED}), 0) as spent,
              coalesce(bool_or(m.state in ('reserved', 'dispatched', 'liability_unknown')), false) as open,
              array_agg(m.id::text) filter (where m.state = 'reserved') as unsent
         from public.model_calls m where m.business_id = $1 and m.reservation_id = $2
     ), ended as (
       update public.reservations r
          set state = case when counted.spent > 0 and not counted.open then 'actual' else 'abandoned' end,
              actual_minor = case when counted.spent > 0 and not counted.open then counted.spent else null end,
              classified_cause = 'budget_stop_ended', classified_cause_id = $3, terminal_at = now()
         from counted
        where r.business_id = $1 and r.id = $2 and r.state = 'held'
          and not exists (select 1 from public.attempts a
                           where a.business_id = r.business_id and a.reservation_id = r.id
                             and a.state not in ('settled', 'abandoned')
                             and (a.dispatch_marker or a.observed or a.state = 'liability_unknown'))
       returning r.envelope_id, r.held_minor
     ), envelope as (
       update public.task_envelopes env
          set held_minor = env.held_minor - ended.held_minor,
              actual_minor = env.actual_minor + counted.spent
         from ended, counted
        where env.business_id = $1 and env.id = ended.envelope_id
     )
     select counted.unsent from ended, counted`,
    [tx.businessId, stop.reservationId, stop.runId],
  );
  // A call the sweep released since the count read it is spent no longer.
  if (ended !== undefined) await giveBackReleased(tx, ended.unsent ?? []);
}

/**
 * The ask, in the terms approved. The spend is what the reservation has
 * committed, never clamped: one past the ceiling is a defect the row's own
 * check refuses (0087), and the transaction goes back.
 */
async function insertAsk(
  tx: TenantQuery,
  stop: BudgetStop,
  askNumber: number,
  consolidated: boolean,
): Promise<void> {
  const inserted = await tx.query<{ id: string }>(
    `insert into public.budget_asks
       (business_id, id, run_id, reservation_id, lease_id, decision_id, ask_number, kind,
        ceiling_minor, spent_minor, currency)
     select $1, $2, $3, $4, $5, d.id, $6, $7, $8, $9, env.currency
       from public.reservations r
       join public.task_envelopes env on env.business_id = r.business_id and env.id = r.envelope_id
       join lateral (
         select id from public.gate_decisions
          where business_id = r.business_id and version_id = r.version_id and decision = 'approve'
          order by seq desc limit 1
       ) d on true
      where r.business_id = $1 and r.id = $4 and r.version_id = $10
     returning id`,
    [
      tx.businessId,
      randomUUID(),
      stop.runId,
      stop.reservationId,
      stop.leaseId,
      askNumber,
      consolidated ? 'consolidated' : 'stop',
      stop.ceilingMinor,
      stop.spentMinor,
      stop.versionId,
    ],
  );
  // A held reservation always stands on an approval (T2). One that does not is
  // this code's defect, and the transaction goes back with nothing ended.
  if (inserted.length !== 1) {
    throw new Error('budget wait: the reservation has no approving decision');
  }
}

/** AW-05's words at the stop: the run waits for a person, and nothing spends until they answer. */
const WAITING_WORDS =
  'The approved ceiling is reached. The run waits for a person to top it up or end it, and nothing spends until they answer.';
/** A stop after the consolidated decision asks no fourth time (execution decisions 15.2). */
const LAST_ASK_WORDS =
  "The consolidated decision was this run's last ask, so the run ends here and a person is told on the task.";

/** The reserve's stop: the run stops and asks or ends, and the refusal says which. Under the reserve's locks. */
export async function stopAtCeiling(
  tx: TenantQuery,
  facts: Facts,
  spentMinor: number,
): Promise<string> {
  const stopped = await stopAtBudget(tx, {
    runId: facts.runId,
    leaseId: facts.leaseId,
    delegationId: facts.delegationId,
    reservationId: facts.reservationId,
    versionId: facts.versionId,
    ceilingMinor: facts.heldMinor,
    spentMinor,
  });
  return stopWords(stopped);
}

/** What a stop tells the caller: the run waits for a person, or it ended at its last ask. */
export const stopWords = (stopped: BudgetStopped): string =>
  stopped.kind === 'waiting' ? WAITING_WORDS : LAST_ASK_WORDS;
