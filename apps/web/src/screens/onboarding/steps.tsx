// SPDX-License-Identifier: AGPL-3.0-only
//
// An onboarding's steps in their phases, as `onboarding.read` answers them (#4201). Each step says
// who does it, what it waits for, whose move it is and the last result written on its task.

import type { ReactElement, ReactNode } from 'react';
import { Card, Chip } from '@launchastro/ui';
import type {
  OnboardingStepView,
  OnboardingView,
  TeamMemberView,
} from '../../../../../packages/core-wire/src/index.ts';

const KIND: Readonly<Record<OnboardingStepView['kind'], string>> = {
  agent: 'Agent runs it',
  person: 'Needs a person',
  client: 'Waits on the client',
};

/** A task's title carries its phase first, for the board; under the phase's own heading it goes. */
const titleOf = ({ title, phase }: OnboardingStepView): string =>
  title.startsWith(`${phase}: `) ? title.slice(phase.length + 2) : title;

function stateWords(step: OnboardingStepView, team: readonly TeamMemberView[]): string {
  if (step.state === 'done') return 'Done';
  if (step.state === 'stopped') return 'Stopped after two failures';
  if (step.state === 'blocked') return 'Waiting on an earlier step';
  if (step.ownerPersonId === null) return 'Ready';
  const owner = team.find((person) => person.personId === step.ownerPersonId)?.name;
  return owner === undefined ? 'Ready: a teammate’s move' : `Ready: ${owner}’s move`;
}

function Step(props: {
  readonly step: OnboardingStepView;
  readonly after: readonly string[];
  readonly team: readonly TeamMemberView[];
  readonly children: ReactNode;
}): ReactElement {
  const { step, after } = props;
  return (
    <li className="list-row" data-step={step.key}>
      <p>
        <strong>{titleOf(step)}</strong>{' '}
        <span data-step-kind>
          <Chip kind="outline">{KIND[step.kind]}</Chip>
        </span>
      </p>
      <p className="t-2" data-step-state>
        {stateWords(step, props.team)}
      </p>
      {after.length === 0 ? null : (
        <p className="t-2" data-step-after>
          After {after.join(', ')}
        </p>
      )}
      {step.result === null ? null : <p data-step-result>{step.result}</p>}
      {props.children}
    </li>
  );
}

export function OnboardingPhases(props: {
  readonly onboarding: OnboardingView;
  readonly team: readonly TeamMemberView[];
  /** What a person may do on a step, drawn under it. */
  readonly act: (step: OnboardingStepView) => ReactNode;
}): ReactElement {
  const { steps } = props.onboarding;
  const titles = new Map(steps.map((step) => [step.key, titleOf(step)]));
  const phases = [...new Set(steps.map((step) => step.phase))];
  return (
    <>
      {phases.map((phase) => (
        <div key={phase} data-onboarding-phase={phase}>
          <Card title={phase} flush>
            <ul className="stack">
              {steps
                .filter((step) => step.phase === phase)
                .map((step) => (
                  <Step
                    key={step.key}
                    step={step}
                    team={props.team}
                    after={step.dependsOn.map(
                      (key) => titles.get(key) ?? 'a step no longer on this client',
                    )}
                  >
                    {props.act(step)}
                  </Step>
                ))}
            </ul>
          </Card>
        </div>
      ))}
    </>
  );
}
