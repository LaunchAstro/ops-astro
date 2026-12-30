// SPDX-License-Identifier: AGPL-3.0-only
//
// Record a ready step's result from the page (#4238), as `onboarding.step_result` takes it. The
// read says whether this person may, so nobody is offered a press the server would refuse.
//
// What is typed and an unanswered press are held above the read (`useStepResult`), so a refresh or
// a failed read loses neither. A press that got no answer may have been stored, and a second
// failure stops the onboarding, so it only ever goes again as it was: same words, same outcome,
// same operation id. The words open for editing once the server has said what became of it.

import { useRef, useState, type ReactElement } from 'react';
import { Banner, Button } from '@launchastro/ui';
import type {
  OnboardingStepView,
  OnboardingView,
} from '../../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { isUndecided } from '../../records/undecided.ts';
import { useCommand } from '../../records/use-command.ts';

type Outcome = 'done' | 'failed';

interface Press {
  readonly outcome: Outcome;
  readonly result: string;
  readonly operationId: string;
}

const without = <T,>(held: Readonly<Record<string, T>>, key: string): Readonly<Record<string, T>> =>
  Object.fromEntries(Object.entries(held).filter(([each]) => each !== key));

export function useStepResult(client: OperationsClient) {
  const { busy, locked, because, run } = useCommand();
  /** The step whose form is open, by its task. */
  const [open, setOpen] = useState<string | null>(null);
  const [words, setWords] = useState<Readonly<Record<string, string>>>({});
  const [unanswered, setUnanswered] = useState<Readonly<Record<string, Press>>>({});
  /** The step the last failure is about. */
  const [failedOn, setFailedOn] = useState<string | null>(null);
  // A second press can arrive before React disables the button.
  const pending = useRef(false);
  /** `onSettled` runs once the server has decided, a no included: the page may be behind it. */
  const send = (taskId: string, outcome: Outcome, onSettled: () => void): void => {
    const lost = unanswered[taskId];
    const result = (words[taskId] ?? '').trim();
    if (pending.current || locked || (lost === undefined && result === '')) return;
    const press = lost ?? { outcome, result, operationId: client.newOperationId() };
    run(
      () => {
        pending.current = true;
        setFailedOn(taskId);
        return client.mutate(
          'onboarding.step_result',
          { recordId: taskId, outcome: press.outcome, result: press.result },
          { operationId: press.operationId },
        );
      },
      (settlement) => {
        pending.current = false;
        if (settlement.kind === 'unknown') {
          setUnanswered((held) => ({ ...held, [taskId]: press }));
          return;
        }
        if (settlement.kind !== 'ok' && isUndecided(settlement.refusal)) return;
        setUnanswered((held) => without(held, taskId));
        if (settlement.kind === 'ok') {
          setWords((held) => without(held, taskId));
          setOpen((now) => (now === taskId ? null : now));
        }
        onSettled();
      },
    );
  };
  return { busy, locked, because, failedOn, open, setOpen, words, setWords, unanswered, send };
}

type Recording = ReturnType<typeof useStepResult>;

interface ResultProps {
  readonly step: OnboardingStepView;
  readonly recording: Recording;
  readonly onSettled: () => void;
}

/** Sends the typed words as done or as failed; a press that got no answer only as it was. */
function ResultButtons({ step, recording, onSettled }: ResultProps): ReactElement {
  const { taskId } = step;
  const { busy, locked, setOpen } = recording;
  const lost = recording.unanswered[taskId];
  const blank = (recording.words[taskId] ?? '').trim() === '';
  return (
    <div>
      {lost === undefined ? (
        <>
          <Button
            disabled={locked || blank}
            onClick={() => recording.send(taskId, 'done', onSettled)}
          >
            {busy ? 'Saving…' : 'Step done'}
          </Button>{' '}
          <Button
            variant="text"
            disabled={locked || blank}
            onClick={() => recording.send(taskId, 'failed', onSettled)}
          >
            It didn’t work
          </Button>{' '}
        </>
      ) : (
        <>
          <Button disabled={locked} onClick={() => recording.send(taskId, lost.outcome, onSettled)}>
            {busy ? 'Saving…' : 'Send again'}
          </Button>{' '}
        </>
      )}
      <Button variant="text" disabled={busy} onClick={() => setOpen(null)}>
        Close
      </Button>
    </div>
  );
}

function ResultForm(props: ResultProps): ReactElement {
  const { step, recording } = props;
  const { taskId } = step;
  const { busy, because, setWords } = recording;
  const lost = recording.unanswered[taskId];
  return (
    <div className="stack" data-step-form>
      <textarea
        className="input"
        aria-label={`Result of: ${step.title}`}
        placeholder="What was found or done"
        rows={3}
        maxLength={2000}
        value={recording.words[taskId] ?? ''}
        readOnly={busy || lost !== undefined}
        onChange={(event) => {
          const { value } = event.target;
          setWords((held) => ({ ...held, [taskId]: value }));
        }}
      />
      {step.failures === 0 ? null : (
        <p className="t-2" data-step-last-try>
          This step has failed once. If it fails again, the onboarding stops.
        </p>
      )}
      <ResultButtons {...props} />
      {because === null || recording.failedOn !== taskId ? null : (
        <p className="field__error" role="alert">
          {because}
          {lost === undefined
            ? null
            : ' It may already be saved. Sending it again does not record it twice.'}
        </p>
      )}
    </div>
  );
}

/** A ready step's way to its result: a button, and the form it opens. */
export function RecordResult(props: ResultProps): ReactElement {
  const { taskId } = props.step;
  const { busy, open, setOpen } = props.recording;
  if (open === taskId) return <ResultForm {...props} />;
  return (
    <div data-step-record>
      <Button variant="text" disabled={busy} onClick={() => setOpen(taskId)}>
        Record result
      </Button>
    </div>
  );
}

/** Whether this step takes a result now. */
export const takesResult = (onboarding: OnboardingView, step: OnboardingStepView): boolean =>
  onboarding.state === 'running' && step.state === 'ready';

/** The open form's step closed, or left this client, meanwhile: what was typed is still shown. */
export function UnsavedResult(props: {
  readonly onboarding: OnboardingView;
  readonly recording: Recording;
}): ReactElement | null {
  const { onboarding, recording } = props;
  const taskId = recording.open;
  if (taskId === null || recording.busy) return null;
  const typed = (recording.words[taskId] ?? '').trim();
  const step = onboarding.steps.find((one) => one.taskId === taskId);
  if (typed === '' || step?.result === typed) return null;
  if (step !== undefined && takesResult(onboarding, step)) return null;
  return (
    <div data-step-unsaved>
      <Banner
        tone="info"
        lead="That step takes no result now, so yours was not saved."
        action={
          <Button
            variant="text"
            onClick={() => {
              recording.setWords((held) => without(held, taskId));
              recording.setOpen(null);
            }}
          >
            Discard
          </Button>
        }
      >
        {typed}
      </Banner>
    </div>
  );
}
