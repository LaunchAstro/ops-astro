// SPDX-License-Identifier: AGPL-3.0-only
//
// Start a client's onboarding from a template (#4236). The read says which templates this person
// may start from, so nobody is offered a start the server would refuse them.
//
// The choice and the press's operation id are held above the read (`useStartOnboarding`), so a
// failed read loses neither: a press that got no answer goes again under its first id, and the
// server answers it as the same start. A client has one onboarding, so a second is refused there.

import { useRef, useState, type FormEvent, type ReactElement } from 'react';
import { Button, Card, Empty } from '@launchastro/ui';
import type { OnboardingTemplateView } from '../../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { isUndecided } from '../../records/undecided.ts';
import { useCommand } from '../../records/use-command.ts';

export function useStartOnboarding(client: OperationsClient, clientId: string) {
  const { busy, locked, because, run } = useCommand();
  const [chosen, setChosen] = useState<string | null>(null);
  /** The start was stored: nothing more to press while the page reads it. */
  const [started, setStarted] = useState(false);
  /** The unanswered press of each template. */
  const held = useRef(new Map<string, string>());
  // A second submit can arrive before React disables the button.
  const pending = useRef(false);
  /** `onSettled` runs once the server has decided, a no included: the page may be behind it. */
  const start = (templateKey: string, onSettled: () => void): void => {
    if (pending.current || locked || started) return;
    run(
      () => {
        pending.current = true;
        const operationId = held.current.get(templateKey) ?? client.newOperationId();
        held.current.set(templateKey, operationId);
        return client.mutate('onboarding.start', { clientId, templateKey }, { operationId });
      },
      (settlement) => {
        pending.current = false;
        if (settlement.kind === 'unknown') return;
        if (settlement.kind !== 'ok' && isUndecided(settlement.refusal)) return;
        held.current.delete(templateKey);
        if (settlement.kind === 'ok') setStarted(true);
        onSettled();
      },
    );
  };
  return { busy, locked: locked || started, because, chosen, setChosen, start };
}

const laidOut = ({ tasks, phases }: OnboardingTemplateView): string =>
  `Makes ${String(tasks)} ${tasks === 1 ? 'task' : 'tasks'} on this client: ${phases.join(', ')}.`;

function TemplateField(props: {
  readonly templates: readonly OnboardingTemplateView[];
  readonly value: string;
  readonly disabled: boolean;
  readonly onChoose: (templateKey: string) => void;
}): ReactElement {
  return (
    <div className="field">
      <label className="tf__k" htmlFor="onboarding-template">
        Template
      </label>
      <select
        id="onboarding-template"
        className="input"
        value={props.value}
        disabled={props.disabled}
        onChange={(event) => props.onChoose(event.target.value)}
      >
        {props.templates.map((one) => (
          <option key={one.key} value={one.key}>
            {`${one.title}, version ${String(one.version)}`}
          </option>
        ))}
      </select>
    </div>
  );
}

interface StartProps {
  readonly starting: ReturnType<typeof useStartOnboarding>;
  readonly clientName: string;
  readonly templates: readonly OnboardingTemplateView[];
  readonly onSettled: () => void;
}

function StartOnboarding(props: StartProps): ReactElement | null {
  const { starting, templates } = props;
  const { busy, locked, because, chosen, setChosen, start } = starting;
  const template = templates.find((one) => one.key === chosen) ?? templates[0];
  if (template === undefined) return null;
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    start(template.key, props.onSettled);
  };
  return (
    <Card title={`Start ${props.clientName}’s onboarding`}>
      <form className="stack" data-onboarding-start onSubmit={submit}>
        <TemplateField
          templates={templates}
          value={template.key}
          disabled={locked}
          onChoose={setChosen}
        />
        <p className="t-2" data-onboarding-lays-out>
          {laidOut(template)}
        </p>
        <div>
          <Button type="submit" disabled={locked}>
            {busy ? 'Starting…' : 'Start onboarding'}
          </Button>
        </div>
        {because === null ? null : (
          <p className="field__error" role="alert">
            {because}
          </p>
        )}
      </form>
    </Card>
  );
}

/** A client without an onboarding: that it has none, and the start where this person may. */
export function NotStarted(props: StartProps): ReactElement {
  return (
    <>
      <Empty
        title={`${props.clientName} has no onboarding yet.`}
        description={
          props.templates.length === 0
            ? 'You can’t start one here: it needs a client that isn’t archived, and leave to add records and tasks across the business.'
            : 'Starting one makes its tasks. Nothing is sent to the client.'
        }
      />
      <StartOnboarding {...props} />
    </>
  );
}
