// SPDX-License-Identifier: AGPL-3.0-only
//
// C80's revert runner (case 8): a live correction reverted forward, observed
// served and showing the original word, and only then timed. A revert that is
// accepted, unknown or failed leaves the page recorded live, with a receipt
// saying why, and an unknown raises a task.
//
// The revert rides the effect register as the publish does: the revision it
// reverts is the publish the register holds, the page must return to the place
// the publish was seen live at (its live receipt), and the provider's
// acceptance is registered the moment it answers or is read back as landed,
// with the time the runner first took the revert up (the job carries no
// decision time, so the interval runs from there, not from a person's
// decision). A revert the register holds
// is observed again and timed from that instant, never sent again; an unknown
// revert the register does not hold waits on a person, asked once. So
// that a revert whose answer never reached the register is never sent blind
// again, its receipt says unknown under the lease before it is sent.
//
// A revert whose deployment the provider shows no record of yet is not reverted
// yet: it is registered and stays accepted, and each later pass looks the
// deployment up again by the revert's commit until the host's last pass asks a
// person once. A pass whose lookup ends after that ask leaves it standing. One
// found for another commit is unknown, asked once.

import {
  readCorrectionForRun,
  recordObservedResult,
  type Database,
  type LiveCorrection,
  type ReceiptOutcome,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import {
  revertCorrection,
  type ProviderResult,
  type RevertOutcome,
} from '../../../core-connectors/src/index.ts';
import {
  observedIn,
  occurrenceFrom,
  seen,
  targetOf,
  type Observations,
} from './live-correction-observations.ts';
import { capturePort } from './live-correction-capture.ts';
import {
  correctionEffectId,
  readCorrectionEffect,
  registerCorrectionEffect,
  latestRevert,
  type RegisteredEffect,
} from './live-correction-effect.ts';
import {
  leaseRefused,
  pageRefused,
  record,
  refused,
  unknownWaits,
  type CorrectionRun,
  type RunnerPorts,
  type RunResult,
} from './live-correction-run.ts';
import type { PassOptions } from './live-correction-runner.ts';

type RevertPorts = Parameters<typeof revertCorrection>[1];

/** What a revert nothing settled asks a person about, once. */
const REVERT_ASK = { step: 'revert', outcome: 'unknown' } as const;

const REVERT_OUTCOME: Readonly<Record<RevertOutcome['state'], ReceiptOutcome>> = {
  reverted: 'reverted',
  revert_accepted: 'accepted',
  unknown: 'unknown',
  failed: 'failed',
};

function revertObservations(outcome: RevertOutcome, operationId: string): Observations {
  if ('code' in outcome)
    return {
      refusals_raised: seen(outcome.code),
      // An unknown raised its task: later runs do not ask again.
      ...(outcome.state === 'unknown' ? { waits_on: seen('person') } : {}),
      decided_at: seen(outcome.decidedAt),
      effect_operation_id: seen(operationId),
    };
  const common = {
    effect_operation_id: seen(operationId),
    published_revision: seen(outcome.revision),
    deployment_id: seen(outcome.deploymentId ?? 'not found yet'),
    decided_at: seen(outcome.decidedAt),
  };
  if (outcome.state === 'revert_accepted') return common;
  return {
    ...common,
    observed_at: seen(outcome.observedAt),
    revert_interval_ms: seen(String(outcome.intervalMs)),
  };
}

/** The correction, its publish and revert as the register holds them, under the lease. */
async function readForRevert(tx: TenantQuery, run: CorrectionRun) {
  const read = await readCorrectionForRun(tx, run);
  if (!read.ok) return read;
  const { correction } = read;
  const live = observedIn(read.lastPublish, 'live_occurrence');
  return {
    ...read,
    occurrence: live === undefined ? undefined : occurrenceFrom(parsed(live)),
    published: await readCorrectionEffect(tx, correction, 'publish'),
    reverted: await readCorrectionEffect(tx, correction, 'revert'),
    last: await latestRevert(tx, correction.id),
  };
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * The provider's revert, registered the moment it answers or is read back as landed, with the
 * time it was first taken up; or, when the register already holds it, read back as landed, so
 * it is observed and timed and never sent twice.
 */
function revertPorts(
  db: Database,
  run: CorrectionRun,
  held: { readonly correction: LiveCorrection; readonly reverted: RegisteredEffect | undefined },
  decidedAt: string,
  ports: RunnerPorts,
): RevertPorts {
  const { correction, reverted } = held;
  const common = {
    readDeployment: ports.readDeployment,
    capture: capturePort(correction.pageUrl, ports.capture),
    raiseTask: async (reason: string) => await ports.raiseTask(reason),
    now: ports.now,
  };
  if (reverted !== undefined) {
    const { revision, deploymentId } = reverted;
    const value = deploymentId === undefined ? { revision } : { revision, deploymentId };
    const landed = { state: 'landed', value } as const;
    return {
      ...common,
      readBack: () => Promise.resolve(landed),
      revert: () => Promise.resolve({ kind: 'ok', value }),
    };
  }
  const register = async (value: { revision: string; deploymentId?: string }) => {
    if (!(await registerCorrectionEffect(db, run, correction, 'revert', { ...value, decidedAt })))
      await ports.raiseTask('EFFECT_NOT_REGISTERED');
  };
  return {
    ...common,
    readBack: async (input) => {
      const back = await ports.revertReadBack(input);
      if (back.state === 'landed') await register(back.value);
      return back;
    },
    revert: async (input) => {
      const answer = await ports.revert(input);
      if (answer.kind === 'ok') await register(answer.value);
      return answer;
    },
  };
}

/**
 * The revert taken under the lease: in one transaction, the correction row locked by the read,
 * it is still live with no revert registered or left unknown, and its receipt says unknown
 * before the send. Of two runners only the first takes it; a lease or worker lost before the
 * answer is registered leaves the next run waiting on a person.
 */
async function takeRevert(db: Database, run: CorrectionRun, correctionId: string) {
  const observations = { effect_operation_id: seen(correctionEffectId(correctionId, 'revert')) };
  return await db.withBusiness(run.business, async (tx) => {
    const read = await readCorrectionForRun(tx, run);
    if (!read.ok) return read;
    const taken =
      read.correction.state !== 'live' ||
      (await latestRevert(tx, correctionId))?.outcome === 'unknown' ||
      (await readCorrectionEffect(tx, read.correction, 'revert')) !== undefined;
    if (taken) return { ok: false, code: 'OUTCOME_UNKNOWN' } as const;
    return await recordObservedResult(tx, {
      ...run,
      step: 'revert',
      outcome: 'unknown',
      observations,
    });
  });
}

/** A registered revert's deployment: as registered, else looked up again by its revision. */
async function withDeployment(
  reverted: RegisteredEffect | undefined,
  ports: RunnerPorts,
): Promise<ProviderResult<RegisteredEffect | undefined>> {
  if (reverted === undefined || reverted.deploymentId !== undefined)
    return { kind: 'ok', value: reverted };
  const found = await ports.findDeployment(reverted.revision);
  if (found.kind !== 'ok') return found;
  const deploymentId = found.value;
  const value = deploymentId === undefined ? reverted : { ...reverted, deploymentId };
  return { kind: 'ok', value };
}

/** Revert a live correction forward, observed and timed (case 8). */
export async function runLiveRevert(
  db: Database,
  run: CorrectionRun,
  ports: RunnerPorts,
  options: PassOptions = {},
): Promise<RunResult> {
  const held = await db.withBusiness(run.business, async (tx) => await readForRevert(tx, run));
  if (!held.ok) return await leaseRefused(held.code, ports);
  const { correction, published } = held;
  if (correction.state !== 'live' || published === undefined) return refused('GATE_NOT_APPROVED');
  const unfenced = await pageRefused(correction, ports);
  if (unfenced !== undefined) return unfenced;
  if (held.reverted === undefined && held.last?.outcome === 'unknown') {
    return await unknownWaits(db, run, REVERT_ASK, ports);
  }
  if (held.reverted === undefined) {
    const marked = await takeRevert(db, run, correction.id);
    if (!marked.ok) return await leaseRefused(marked.code, ports);
  }
  const found = await withDeployment(held.reverted, ports);
  // A deployment found for another commit is never the revert's: a person is asked, once.
  if (found.kind !== 'ok') return await unknownWaits(db, run, REVERT_ASK, ports, found.code);
  const reverted = found.value;
  const decided = Date.parse(reverted?.decidedAt ?? '');
  const decidedAt = Number.isFinite(decided) ? decided : ports.now();
  const input = {
    publishedRevision: published.revision,
    target: targetOf(correction),
    occurrence: held.occurrence,
    seam: correction.seam,
    decidedAt,
  };
  const iso = new Date(decidedAt).toISOString();
  const outcome = await revertCorrection(
    input,
    revertPorts(db, run, { correction, reverted }, iso, ports),
  );
  return await recordRevert(db, run, correction.id, outcome, ports, options);
}

/**
 * The revert as this pass saw it. Accepted with no deployment found yet is not reverted yet,
 * until the host's last pass asks a person once. Accepted is written only while no person was
 * asked: a pass whose lookup or read ends after an ask leaves it standing.
 */
async function recordRevert(
  db: Database,
  run: CorrectionRun,
  correctionId: string,
  outcome: RevertOutcome,
  ports: RunnerPorts,
  options: PassOptions,
): Promise<RunResult> {
  const notYet = outcome.state === 'revert_accepted' && outcome.deploymentId === undefined;
  if (notYet && options.lastPass === true)
    return await unknownWaits(db, run, REVERT_ASK, ports, 'DEPLOYMENT_NOT_FOUND');
  if (outcome.state === 'unknown') await ports.raiseTask(outcome.code);
  const result = {
    step: 'revert',
    outcome: REVERT_OUTCOME[outcome.state],
    observations: revertObservations(outcome, correctionEffectId(correctionId, 'revert')),
  } as const;
  if (outcome.state !== 'revert_accepted') return await record(db, run, result, ports);
  const asked = notYet ? 'DEPLOYMENT_NOT_FOUND' : 'OUTCOME_UNKNOWN';
  return await record(db, run, result, ports, asked);
}
