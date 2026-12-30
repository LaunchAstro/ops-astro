// SPDX-License-Identifier: AGPL-3.0-only
// Duplicate without contents (MP-4-8). Only the title and step names carry over.
// Confirmation applies to the exact shell and client the server warned about.
// An edit during a send invalidates its warning too (REVIEW-2D-1).

import { StyledSelect } from '@launchastro/ui';
import { useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import type { WireRefusal } from '../../operations/client.ts';
import type { InternalTaskDetail as Task } from '../../../../../packages/core-wire/src/index.ts';
import { useCommand } from '../../records/use-command.ts';
import { useFieldId } from './field-ids.ts';
import {
  CARRIED_TEXT_NAMES_CLIENT,
  type ClientChoice,
  type DuplicateDelivery,
  type DuplicateRequest,
  type DuplicateSender,
} from './client-seam.ts';

export interface DuplicateFormProps {
  readonly task: Task;
  /** The clients it may be started for: every choice but the task's own. */
  readonly choices: readonly ClientChoice[];
  readonly send: DuplicateSender;
  readonly delivery?: DuplicateDelivery;
  readonly onDuplicated: (key: string) => void;
  readonly onCancel: () => void;
}

interface Shell {
  readonly title: string;
  readonly stepNames: readonly string[];
}

const carriedWarning = (refusal: WireRefusal): boolean => {
  const code: string = refusal.code;
  return code === CARRIED_TEXT_NAMES_CLIENT;
};

function CarriedField(props: {
  readonly id: string;
  readonly field: string;
  readonly label: string;
  readonly value: string;
  readonly warned: boolean;
  readonly onChange: (value: string) => void;
}): ReactElement {
  return (
    <div className="stack" data-carried={props.field}>
      <label className="tf__k" htmlFor={props.id}>
        {props.label}
      </label>
      <input
        id={props.id}
        className="input"
        value={props.value}
        aria-invalid={props.warned ? true : undefined}
        onChange={(event) => props.onChange(event.target.value)}
      />
      <span className="field__hint">Carried from the old task</span>
      {props.warned ? (
        <span className="field__error" data-carried-warning>
          This carried text names the old task’s client.
        </span>
      ) : null}
    </div>
  );
}

/** The shell as the old task holds it: its title and its subtasks' names. */
const shellOf = (task: Task): Shell => ({
  title: task.title ?? '',
  stepNames: task.steps.map((step) => step.title ?? ''),
});

/**
 * The confirm for carried text: none to give (nothing warned, or edited since
 * the warning, so the next send is checked again), asked on the warned shell,
 * or given for it.
 */
type Confirm = 'unasked' | 'asked' | 'given';

/**
 * The shell as edited, the chosen client, the fields warned, and the send.
 * `edits` counts edits to the shell or client, so a warning that settles after
 * one knows the shell it warned on is no longer the one on screen.
 */
function useDuplicate(props: DuplicateFormProps) {
  const { task, delivery } = props;
  const complete = useCompletion(props);
  const [shell, setShell] = useState<Shell>(() => shellOf(task));
  const [client, setChosen] = useState('');
  const [warned, setWarned] = useState<ReadonlySet<string>>(new Set());
  const [confirm, setConfirm] = useState<Confirm>('unasked');
  const command = useCommand();
  const edits = useRef(0);
  const setClient = (next: string): void => {
    edits.current += 1;
    setChosen(next);
    setConfirm('unasked');
  };
  const edit = (field: string, next: Shell): void => {
    edits.current += 1;
    setShell(next);
    setConfirm('unasked');
    if (!warned.has(field)) return;
    const rest = new Set(warned);
    rest.delete(field);
    setWarned(rest);
  };
  const create = (): void => {
    const request: DuplicateRequest = {
      recordId: task.id,
      client,
      title: shell.title.trim(),
      stepNames: shell.stepNames.map((name) => name.trim()),
      confirmCarried: confirm === 'given',
    };
    const sentAt = edits.current;
    command.run(
      () => props.send(request),
      (settlement) => {
        if (settlement.kind === 'ok') {
          const key = settlement.value.detail?.['key'];
          if (typeof key === 'string') complete(key);
        } else if (settlement.kind !== 'unknown' && carriedWarning(settlement.refusal)) {
          if (edits.current !== sentAt) return;
          setWarned(new Set(settlement.refusal.names));
          setConfirm('asked');
        }
      },
    );
  };
  const blocked = delivery?.pending || delivery?.receipt || confirm === 'asked';
  const ready = !blocked && client !== '' && shell.title.trim() !== '';
  return { shell, client, setClient, warned, confirm, setConfirm, command, edit, create, ready };
}

function useCompletion(props: DuplicateFormProps) {
  const active = useRef(true);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  return (key: string): void => {
    if (active.current) props.onDuplicated(key);
    else props.delivery?.remember(key);
  };
}

type Duplicate = ReturnType<typeof useDuplicate>;

function ClientPick(props: {
  readonly choices: readonly ClientChoice[];
  readonly form: Duplicate;
}): ReactElement {
  const id = useFieldId()('duplicate-client');
  return (
    <>
      <label className="tf__k" htmlFor={id}>
        Client
      </label>
      <StyledSelect
        id={id}
        className="input"
        value={props.form.client}
        onChange={(event) => props.form.setClient(event.target.value)}
      >
        <option value="">Choose a client</option>
        {props.choices.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.name}
          </option>
        ))}
      </StyledSelect>
    </>
  );
}

/** The title and each subtask's name, carried and editable. */
function CarriedShell(props: { readonly form: Duplicate }): ReactElement {
  const { shell, warned, edit } = props.form;
  const fieldId = useFieldId();
  return (
    <>
      <CarriedField
        id={fieldId('duplicate-title')}
        field="title"
        label="Title"
        value={shell.title}
        warned={warned.has('title')}
        onChange={(title) => edit('title', { ...shell, title })}
      />
      {shell.stepNames.map((name, index) => {
        const field = `stepNames.${index}`;
        return (
          <CarriedField
            key={field}
            id={fieldId(`duplicate-step-${index}`)}
            field={field}
            label={`Subtask ${index + 1}`}
            value={name}
            warned={warned.has(field)}
            onChange={(text) =>
              edit(field, { ...shell, stepNames: shell.stepNames.with(index, text) })
            }
          />
        );
      })}
    </>
  );
}

/** The confirmation while a warning shows, with the server's words; or any other refusal, quoted. */
function Answer(props: { readonly form: Duplicate }): ReactElement | null {
  const { warned, confirm, setConfirm, command } = props.form;
  const id = useFieldId()('duplicate-confirm');
  const failure = command.failure;
  const refusal = failure === null || failure.kind === 'unknown' ? null : failure.refusal;
  if (refusal !== null && carriedWarning(refusal)) {
    return warned.size === 0 || confirm === 'unasked' ? null : (
      <label className="field__hint" htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          checked={confirm === 'given'}
          onChange={(event) => setConfirm(event.target.checked ? 'given' : 'asked')}
        />{' '}
        {refusal.fixes.join(' ')} Keep the carried text as it is.
      </label>
    );
  }
  return failure === null ? null : (
    <p className="field__error" role="alert">
      {failure.because}
    </p>
  );
}

export function DuplicateForm(props: DuplicateFormProps): ReactElement {
  const form = useDuplicate(props);
  return (
    <form
      className="stack"
      aria-label="Duplicate without contents"
      onSubmit={(event) => {
        event.preventDefault();
        if (form.ready) form.create();
      }}
    >
      <h3 className="t-title">Duplicate without contents</h3>
      <p className="field__hint">
        A new task for the client you choose, from this shell only. This task stays as it is.
      </p>
      <ClientPick choices={props.choices} form={form} />
      <CarriedShell form={form} />
      <Answer form={form} />
      {props.delivery?.receipt ? (
        <div role="status">
          Duplicated as {props.delivery.receipt}.{' '}
          <button
            type="button"
            className="btn"
            data-duplicate="another"
            onClick={() => props.delivery?.remember(null)}
          >
            Create another copy
          </button>
        </div>
      ) : null}
      <div className="dtp__head">
        <button
          className="btn btn--primary"
          type="submit"
          data-duplicate="create"
          disabled={form.command.busy || !form.ready}
        >
          Create
        </button>
        <button className="btn" type="button" data-duplicate="cancel" onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
