// SPDX-License-Identifier: AGPL-3.0-only
//
// The click-through seed's runs (SR-1), each on a task `click-through-work.mjs`
// has just made. `w` is that file's world: the cast, and its calls as the
// admin (`as(w.admin, ...)`) and as the seeded agent (`asAgent`).

import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { sweepExpiredLeases } from '../../packages/core-runtime/src/recovery/sweep.ts';
import { stopAtCeiling } from './click-through-stop.ts';

/** A plain step, and the product's synthetic effect a launched run dispatches. */
const COMPOSE = { kind: 'compose', payload: { tone: 'plain' } };
const EFFECT = { kind: 'synthetic_comment', payload: {} };
/** Below one call's priced maximum, so the run stops at its ceiling. */
const SMALL_CEILING = 400;
/** Long enough to dispatch under across a slow link, short enough to wait out. */
const LOST_LEASE_SECONDS = 30;
/** The helper's hour, the longest lease a pickup may name (MAXIMUM_LEASE_SECONDS). */
const HELPER_SECONDS = 3_600;

/** A purpose of its own: an agent holds one live delegation per purpose. */
function purpose(w) {
  w.purposes += 1;
  return `click_through_${String(Date.now())}_${String(w.purposes)}`;
}

/**
 * Proposed by the admin, approved by her, and picked up by the agent, on the
 * server's default lease unless `leaseSeconds` names one.
 */
async function working(w, id, step = COMPOSE, ceiling = 2_000, leaseSeconds) {
  const proposal = await propose(w, id, step, ceiling);
  const approved = await approve(w, proposal.gateId, proposal.versionId);
  return await w.asAgent(undefined, {
    command: 'task.pickup',
    reservationId: approved.reservationId,
    ...(leaseSeconds === undefined ? {} : { leaseSeconds }),
  });
}

/** The admin's proposal on the task, waiting for a person until decided. */
async function propose(w, id, step = COMPOSE, ceiling = 2_000) {
  return await w.as(w.admin, {
    command: 'task.propose',
    recordId: id,
    expectedRevision: await w.revision(id),
    purpose: purpose(w),
    maximumMinor: ceiling,
    currency: 'AUD',
    payload: { instruction: 'a made-up piece of work for the click-through' },
    step,
  });
}

function approve(w, gateId, versionId) {
  return w.as(w.admin, {
    command: 'task.decide',
    gateId,
    versionId,
    decision: 'approve',
    note: 'approved for the click-through',
  });
}

/** The worker's handback; with a successor, its output as the next version for review. */
function handBack(w, picked, successor) {
  const output = { maximumMinor: 2_000, currency: 'AUD', payload: { change: 'made-up output' } };
  return w.asAgent(picked.credential, {
    command: 'task.handback',
    leaseId: picked.leaseId,
    fence: picked.fence,
    outcome: 'completed',
    report: { summary: 'a made-up draft, done' },
    actualMinor: null,
    ...(successor === null
      ? {}
      : { successor: { ...output, purpose: purpose(w), step: successor } }),
  });
}

/** Version 1 approved, the worker's version 2 waiting for a person. */
export async function reviewWaiting(w, id) {
  await handBack(w, await working(w, id), EFFECT);
}

/** In review (#2256): the task started, its first proposal waiting, undecided. */
export async function inReview(w, id) {
  await w.as(w.admin, {
    command: 'task.start',
    recordId: id,
    expectedRevision: await w.revision(id),
  });
  await propose(w, id);
}

/** Why the cancelled item's proposal was stopped, kept as its lineage's reason. */
const CANCEL_REASON = 'the stand was booked another way';

/** Cancelled (#2256): a proposal stopped by `task.cancel` before anyone decided it. */
export async function cancelled(w, id) {
  const proposal = await propose(w, id);
  await w.as(w.admin, {
    command: 'task.cancel',
    recordId: id,
    lineageId: proposal.lineageId,
    reason: CANCEL_REASON,
  });
}

/** Stopped at its ceiling as the broker stops it: the run waits for a person. */
export async function stopAtCap(w, id) {
  const picked = await working(w, id, COMPOSE, SMALL_CEILING);
  await stopAtCeiling(w.database, w.cast.businessId, picked.leaseId);
}

/** The reviewed output approved and launched on a short lease, its effect dispatched. */
export async function dispatched(w, id) {
  const output = await handBack(w, await working(w, id, EFFECT), EFFECT);
  const launch = await approve(w, output.successorGateId, output.successorVersionId);
  const picked = await w.asAgent(undefined, {
    command: 'task.pickup',
    reservationId: launch.reservationId,
    leaseSeconds: LOST_LEASE_SECONDS,
  });
  await w.asAgent(picked.credential, {
    command: 'task.dispatch',
    leaseId: picked.leaseId,
    fence: picked.fence,
  });
  return picked;
}

/**
 * The worker is gone: its leases run out, judged by the database's clock, and
 * the sweep leaves each outcome to a person.
 */
export async function sweepLost(w, lost) {
  const [left] = await w.query(
    `select greatest(0, extract(epoch from max(expires_at) - clock_timestamp()))::float8 as s
       from public.leases where business_id = $1 and id = any($2)`,
    [w.cast.businessId, lost.map((picked) => picked.leaseId)],
  );
  await wait(Math.ceil(Number(left.s) * 1000) + 500);
  await w.database.withBusiness(w.cast.businessId, (tx) => sweepExpiredLeases(tx));
}

/**
 * The agent hands reading the task to a helper agent of the business, for the
 * hour: the helper's read ends with the lease, so the lease runs the hour too.
 */
export async function handToHelper(w, id) {
  const picked = await working(w, id, COMPOSE, 2_000, HELPER_SECONDS);
  await w.asAgent(picked.credential, {
    command: 'run.delegate_child',
    leaseId: picked.leaseId,
    fence: picked.fence,
    helperActorId: await ensureHelper(w),
    purpose: 'click_through_helper',
    collections: ['task'],
    actions: ['read'],
    expiresInSeconds: HELPER_SECONDS,
  });
}

/** The helper agent: an actor and a login, found by the login's fixed subject. */
async function ensureHelper(w) {
  const subject = `click-through-helper-${w.cast.businessId}`;
  return await w.database.withBusiness(w.cast.businessId, async (tx) => {
    const [held] = await tx.query(
      `select al.actor_id from public.actor_logins al join public.logins l on l.id = al.login_id
        where al.business_id = $1 and l.subject = $2`,
      [tx.businessId, subject],
    );
    if (held !== undefined) return held.actor_id;
    const [actorId, loginId] = [randomUUID(), randomUUID()];
    const [made] = await tx.query(
      `select public.create_agent_actor($2, a.person_id, null) as id
         from public.actors a where a.business_id = $1 and a.id = $3`,
      [tx.businessId, actorId, w.cast.adminActorId],
    );
    if (made?.id !== actorId) throw new Error('click-through: the helper agent was not made');
    await tx.query(
      `insert into public.logins (business_id, id, provider, subject) values ($1,$2,'supabase',$3)`,
      [tx.businessId, loginId, subject],
    );
    await tx.query(
      `insert into public.actor_logins (business_id, id, login_id, actor_id, linked_by_actor_id)
       values ($1, $2, $3, $4, $5)`,
      [tx.businessId, randomUUID(), loginId, actorId, w.cast.adminActorId],
    );
    return actorId;
  });
}

/** Finished work: approved, picked up and handed back completed. */
export async function finished(w, id) {
  await handBack(w, await working(w, id), null);
}
