// SPDX-License-Identifier: AGPL-3.0-only
//
// New client onboarding (C41-A, CS-15.2, CS-15.4): start lays a template out as tasks; step_result records a step and moves on.

import {
  checkAuthority,
  claimOnboarding,
  closeStep,
  closeStepMove,
  deriveSource,
  failStep,
  insertStepTask,
  insertSteps,
  isClientLive,
  isUuid,
  lockStepOfTask,
  nameStepResult,
  ONBOARDING_TEMPLATES,
  raiseStepMoves,
  stepTaskTitle,
  subjectsOf,
  writeComment,
  type EntryPoint,
  type OnboardingTemplate,
  type Session,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import { completeStepTask } from './onboarding-complete.ts';
import { grantsStillHold, type StepAsked, type StillHolds } from './onboarding-authority.ts';
import { refuseCommand, refuseNotFound, type CommandRefusal } from './refusal.ts';
import { textOf } from './record-create.ts';
import { representedPerson } from './tasks-comment.ts';
import {
  applied,
  refused,
  type CarriedWrite,
  type HandlerOutcome,
  type Refused,
} from './outcome.ts';

const FIXES: Readonly<Record<string, string>> = {
  templateKey: `Send templateKey as one of: ${Object.keys(ONBOARDING_TEMPLATES).join(', ')}.`,
  recordId: 'Send recordId as the id of the step’s task.',
  outcome: 'Send outcome as done or failed.',
  result: 'Send result as what the step found or did, 1 to 2000 characters.',
};

const invalidRefusal = (field: string): CommandRefusal =>
  refuseCommand('FIELD_VALUE_INVALID', [field], [FIXES[field] ?? '']);

const invalid = (field: string): HandlerOutcome => refused(invalidRefusal(field));

const notPermitted = (state: string, fix: string): HandlerOutcome =>
  refused(refuseCommand('TRANSITION_NOT_PERMITTED', [`state=${state}`], [fix]));

async function holdsTaskWrite(tx: TenantQuery, session: Session): Promise<boolean> {
  const held = await checkAuthority(tx, subjectsOf(session), {
    collection: 'task',
    action: 'write',
    scope: { kind: 'business', id: null },
  });
  return held.ok;
}

/** The template the start names, or the refusal that stops it, before anything is written. */
async function checkStart(
  tx: TenantQuery,
  context: CommandContext,
  request: { readonly clientId: string; readonly templateKey?: unknown },
): Promise<OnboardingTemplate | HandlerOutcome> {
  const template =
    typeof request.templateKey === 'string' &&
    Object.hasOwn(ONBOARDING_TEMPLATES, request.templateKey)
      ? ONBOARDING_TEMPLATES[request.templateKey]
      : undefined;
  if (template === undefined) return invalid('templateKey');
  // Another business's client is hidden by RLS, so it answers as a made-up id
  // does; an archived one (#2209) too, read `for share` so an archive waits.
  if (!isUuid(request.clientId) || !(await isClientLive(tx, request.clientId))) {
    return refused(refuseNotFound());
  }
  if (!(await holdsTaskWrite(tx, context.session))) {
    return refused(
      refuseCommand(
        'SCOPE_NOT_GRANTED',
        ['task:write'],
        ['Starting an onboarding lays out tasks: ask for task:write across the business.'],
      ),
    );
  }
  return template;
}

/**
 * Lay the template out as tasks. Each task carries an applied event of its own
 * (`Applied.carried`), so its history shows its creation.
 */
export async function startOnboarding(
  tx: TenantQuery,
  context: CommandContext,
  request: { readonly clientId: string; readonly templateKey?: unknown },
): Promise<HandlerOutcome> {
  const template = await checkStart(tx, context, request);
  if (!('steps' in template)) return template;
  const clientId = request.clientId.toLowerCase();
  const onboardingId = await claimOnboarding(tx, {
    clientId,
    templateKey: template.key,
    templateVersion: template.version,
    startedBy: context.session.actorId,
  });
  if (onboardingId === undefined) {
    return notPermitted('started', 'This client is already onboarding; open its tasks instead.');
  }
  const laid = [];
  for (const step of template.steps) {
    // One at a time: each task ranks after the one laid out before it.
    // oxlint-disable-next-line no-await-in-loop
    const taskId = await insertStepTask(tx, {
      taskTypeId: context.spine.taskTypeId,
      stateId: context.spine.states.find((one) => one.machineCategory === 'unstarted')?.id,
      source: deriveSource('person', context.entryPoint),
      clientId,
      title: stepTaskTitle(step),
    });
    laid.push({ ...step, taskId });
  }
  const steps = await insertSteps(tx, onboardingId, laid);
  const ready = steps.filter((one) => one.state === 'ready').map((one) => one.key);
  await raiseStepMoves(tx, onboardingId, ready);
  return {
    ...applied(clientId, null, {
      onboardingId,
      templateKey: template.key,
      templateVersion: template.version,
      steps: steps.map((one) => ({
        key: one.key,
        phase: one.phase,
        kind: one.kind,
        taskId: one.taskId,
        dependsOn: one.dependsOn,
        state: one.state,
      })),
    }),
    carried: laid.map((one) => ({ recordId: one.taskId })),
  };
}

const STEP_FIXES: Readonly<Record<string, string>> = {
  blocked: 'Close the steps this one waits on first.',
  done: 'This step is already closed; its result is on its task.',
  stopped: 'This step stopped the onboarding; a person restarts it.',
};

const NOT_RUNNING = 'This onboarding is not running; a person restarts it.';
const AGENT_FIX = 'An agent records agent steps; a person records this step’s result.';
const AGENT_ONLY = refuseCommand('DELEGATION_EXCLUDES_OPERATION', ['kind'], [AGENT_FIX]);

const STOPPED_REPORT =
  'Onboarding stopped after two failed attempts at this step. Nothing further runs until a person restarts it.';

/** The outcome and the text, or the refusal, before any lock is taken. */
function parseResult(
  request: { readonly recordId: string; readonly outcome?: unknown; readonly result?: unknown },
  commentTypeId: string | undefined,
):
  | { readonly outcome: 'done' | 'failed'; readonly text: string; readonly commentTypeId: string }
  | Refused {
  // Absent is a missing field; present and not ours answers as a made-up record does.
  if (typeof request.recordId !== 'string') return refused(invalidRefusal('recordId'));
  if (!isUuid(request.recordId)) return refused(refuseNotFound());
  const outcome = request.outcome;
  if (outcome !== 'done' && outcome !== 'failed') return refused(invalidRefusal('outcome'));
  const text = textOf(request.result, 2000);
  if (text === null) return refused(invalidRefusal('result'));
  if (commentTypeId === undefined) {
    return refused(
      refuseCommand(
        'DEPENDENCY_NOT_LANDED',
        ['task_comment'],
        ['This business has no comment record type installed, so a task cannot hold a result.'],
      ),
    );
  }
  return { outcome, text, commentTypeId };
}

/** A done step closes and parks what it opens with its owner; a second failure stops the onboarding. */
async function moveOn(
  tx: TenantQuery,
  { step, siblings }: NonNullable<Awaited<ReturnType<typeof lockStepOfTask>>>,
  outcome: 'done' | 'failed',
  actorId: string,
): Promise<{ readonly opened: readonly string[]; readonly stopped: boolean }> {
  if (outcome === 'failed') return { opened: [], stopped: await failStep(tx, step) };
  const opened = await closeStep(tx, step, siblings);
  await closeStepMove(tx, step, actorId);
  await raiseStepMoves(tx, step.onboardingId, opened);
  return { opened, stopped: false };
}

/**
 * A step's result on its own task, authority asked again under the lock;
 * agents record agent steps only (ORCH79). The result and any stop report
 * record `onBehalfOfPersonId`, the person an agent's result is written for
 * (catalogue #414); null for a person's own. A person's done result completes the task with the
 * step (`complete`, #4240), asked before anything is written; an agent completes no task.
 */
export async function writeStepResult(
  tx: TenantQuery,
  author: {
    readonly actorId: string;
    readonly actorKind: 'person' | 'agent';
    readonly entryPoint: EntryPoint;
    readonly commentTypeId: string | undefined;
    readonly stillHolds: StillHolds;
    readonly onBehalfOfPersonId: string | null;
    readonly complete?: (step: StepAsked) => Promise<readonly CarriedWrite[] | Refused>;
  },
  request: { readonly recordId: string; readonly outcome?: unknown; readonly result?: unknown },
): Promise<HandlerOutcome> {
  const parsed = parseResult(request, author.commentTypeId);
  if ('refusal' in parsed) return parsed;
  const { outcome, text, commentTypeId } = parsed;
  const found = await lockStepOfTask(tx, request.recordId.toLowerCase());
  if (found === undefined) return refused(refuseNotFound());
  const asked = { clientId: found.clientId, taskId: found.step.taskId };
  const lost = await author.stillHolds(asked);
  if (lost !== undefined) return refused(lost);
  if (author.actorKind === 'agent' && found.step.kind !== 'agent') return refused(AGENT_ONLY);
  if (found.onboardingState !== 'running') return notPermitted(found.onboardingState, NOT_RUNNING);
  if (found.step.state !== 'ready') {
    return notPermitted(found.step.state, STEP_FIXES[found.step.state] ?? '');
  }
  const completed = outcome === 'done' ? await author.complete?.(asked) : undefined;
  if (completed !== undefined && 'refusal' in completed) return completed;
  const comment = {
    taskId: found.step.taskId,
    authorActorId: author.actorId,
    commentType: 'system' as const,
    audience: 'internal' as const,
    source: deriveSource(author.actorKind, author.entryPoint),
    onBehalfOfPersonId: author.onBehalfOfPersonId,
  };
  const written = await writeComment(tx, commentTypeId, { ...comment, body: text });
  await nameStepResult(tx, found.step, written);
  const { opened, stopped } = await moveOn(tx, found, outcome, author.actorId);
  if (stopped) await writeComment(tx, commentTypeId, { ...comment, body: STOPPED_REPORT });
  const answer = applied(found.step.taskId, null, {
    step: found.step.key,
    outcome,
    opened,
    stopped,
  });
  return completed === undefined || completed.length === 0
    ? answer
    : { ...answer, carried: completed };
}

export async function recordStepResult(
  tx: TenantQuery,
  context: CommandContext,
  request: { readonly recordId: string; readonly outcome?: unknown; readonly result?: unknown },
): Promise<HandlerOutcome> {
  const byPerson = context.session.credentialScope === undefined;
  return await writeStepResult(
    tx,
    {
      actorId: context.session.actorId,
      actorKind: byPerson ? 'person' : 'agent',
      entryPoint: context.entryPoint,
      commentTypeId: context.spine.taskCommentTypeId,
      stillHolds: await grantsStillHold(tx, context.session),
      onBehalfOfPersonId: representedPerson(context.session),
      ...(byPerson
        ? { complete: async (step: StepAsked) => await completeStepTask(tx, context, step) }
        : {}),
    },
    request,
  );
}
