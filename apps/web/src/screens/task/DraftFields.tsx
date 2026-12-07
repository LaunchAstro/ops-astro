// SPDX-License-Identifier: AGPL-3.0-only
//
// The new-task draft's fields (MP-4-13, DN-01, DN-05), laid out like an open
// task's panel (#2586): the name at the top; the two-column grid of assignee
// (`DraftOwner.tsx`), client and stage (`DraftDetails.tsx`), due date,
// estimate, category, status and page link; then the description and the
// subtasks. No tags, time or note: those are added once the task exists. Each
// change goes straight to `put`, which keeps the draft for its person; nothing
// here writes to the server. While Create is out every field is read-only, so
// the draft its answer settles is the one it sent.

import { Icon, StyledSelect } from '@launchastro/ui';
import { useState, type KeyboardEvent, type ReactElement, type RefObject } from 'react';
import { TASK_CATEGORIES } from '../../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { DraftClient, DraftStage } from './DraftDetails.tsx';
import { DraftField } from './DraftField.tsx';
import { DraftOwner } from './DraftOwner.tsx';
import { Select, type Choice } from './DraftSelect.tsx';
import { ESTIMATE_CHOICES, estimateWords } from './estimates.ts';
import type { TaskDraft } from './task-draft.ts';

export interface DraftFieldsProps {
  /** Reads the assignee and client choices; nothing here writes. */
  readonly client: OperationsClient;
  readonly draft: TaskDraft;
  readonly put: (next: Partial<TaskDraft>) => void;
  /** The name field, focused on open and on an empty-name refusal. */
  readonly name: RefObject<HTMLInputElement | null>;
  /** Create is out: nothing is edited until it answers. */
  readonly locked: boolean;
  /** A fresh draft, not one kept from before: only it is given the creator as assignee. */
  readonly fresh?: boolean;
  /** Shows a guess on the fresh draft without keeping it (the creator as assignee). */
  readonly prefill?: (next: Partial<TaskDraft>) => void;
}

export function DraftFields(props: DraftFieldsProps): ReactElement {
  const { draft, put, locked } = props;
  return (
    <>
      <DraftName {...props} />
      <div className="dtp__fields">
        <DraftOwner {...props} />
        <DraftClient {...props} />
        <DraftDue {...props} />
        <DraftEstimate {...props} />
        <Select
          id="panel-draft-category"
          label="Category"
          locked={locked}
          value={draft.category}
          choices={CATEGORIES}
          onChoose={(category) => {
            put({ category });
          }}
        />
        <DraftStage {...props} />
        <DraftStatus locked={locked} />
        <DraftPageLink {...props} />
      </div>
      <DraftField id="panel-draft-description" label="Description" wide>
        <textarea
          id="panel-draft-description"
          className="tf__ta"
          rows={4}
          readOnly={locked}
          value={draft.description}
          onChange={(event) => {
            put({ description: event.target.value });
          }}
        />
      </DraftField>
      <DraftSteps {...props} />
    </>
  );
}

/** The name at the top, as an open task's. */
function DraftName({ draft, put, locked, name }: DraftFieldsProps): ReactElement {
  return (
    <input
      ref={name}
      id="panel-draft-name"
      className="sb__name"
      type="text"
      aria-label="Task name"
      placeholder="Task name"
      readOnly={locked}
      value={draft.title}
      onChange={(event) => {
        put({ title: event.target.value });
      }}
    />
  );
}

const CATEGORIES: readonly Choice[] = TASK_CATEGORIES.list().map((category) => ({
  id: category.id,
  title: category.label,
}));

function DraftDue({ draft, put, locked }: DraftFieldsProps): ReactElement {
  return (
    <DraftField id="panel-draft-due" label="Due date">
      <input
        id="panel-draft-due"
        className="input"
        type="date"
        readOnly={locked}
        value={draft.due ?? ''}
        onChange={(event) => {
          put({ due: event.target.value === '' ? null : event.target.value });
        }}
      />
    </DraftField>
  );
}

function DraftEstimate({ draft, put, locked }: DraftFieldsProps): ReactElement {
  return (
    <DraftField id="panel-draft-estimate" label="Estimate">
      <StyledSelect
        id="panel-draft-estimate"
        className="input"
        disabled={locked}
        value={draft.estimate === null ? '' : String(draft.estimate)}
        onChange={(event) => {
          put({ estimate: event.target.value === '' ? null : Number(event.target.value) });
        }}
      >
        <option value="">Not set</option>
        {ESTIMATE_CHOICES.map((minutes) => (
          <option key={minutes} value={minutes}>
            {estimateWords(minutes)}
          </option>
        ))}
      </StyledSelect>
    </DraftField>
  );
}

/** A new task starts Active (#2582); its status is changed on the task once it exists. */
function DraftStatus({ locked }: { readonly locked: boolean }): ReactElement {
  return (
    <DraftField id="panel-draft-status" label="Status">
      <StyledSelect
        id="panel-draft-status"
        className="input"
        disabled={locked}
        value="active"
        onChange={() => {}}
      >
        <option value="active">Active</option>
      </StyledSelect>
    </DraftField>
  );
}

/** Link here takes the address being read, as the open panel's does; Create writes it. */
function DraftPageLink({ draft, put, locked }: DraftFieldsProps): ReactElement {
  return (
    <DraftField id="panel-draft-page-link" label="Page link">
      <div className="dtp__link">
        <span className="card__sub" data-page-link="value">
          {draft.pageLink ?? 'nothing yet'}
        </span>
        <button
          id="panel-draft-page-link"
          className="dtp__action"
          aria-label={draft.pageLink === null ? 'Link here' : 'Relink'}
          title={draft.pageLink === null ? 'Link here' : 'Relink'}
          type="button"
          data-page-link="set"
          disabled={locked}
          onClick={() => {
            put({ pageLink: `${window.location.pathname}${window.location.hash}` });
          }}
        >
          <Icon name="link" size="xs" />
        </button>
      </div>
    </DraftField>
  );
}

/** The subtasks, as the open panel lists them: Enter adds the typed name once, whatever its case. */
function DraftSteps({ draft, put, locked }: DraftFieldsProps): ReactElement {
  const [text, setText] = useState('');
  const add = (event: KeyboardEvent<HTMLInputElement>): void => {
    // An Enter that ends an input method's composition is the composition's.
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (locked) return;
    const wanted = text.trim();
    setText('');
    const held = draft.steps.some((step) => step.toLowerCase() === wanted.toLowerCase());
    if (wanted !== '' && !held) put({ steps: [...draft.steps, wanted] });
  };
  return (
    <section className="sb__sect" data-steps>
      <div className="sb__sh">
        <span className="sb__k">Subtasks</span>
      </div>
      <ul className="sb__steps">
        {draft.steps.map((step) => (
          <StepItem key={step} step={step} draft={draft} put={put} locked={locked} />
        ))}
      </ul>
      <input
        id="panel-draft-steps"
        className="field__input"
        data-draft-step-add
        type="text"
        aria-label="Add a subtask"
        placeholder="+ Add subtask…"
        readOnly={locked}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
        }}
        onKeyDown={add}
      />
    </section>
  );
}

function StepItem(
  props: Pick<DraftFieldsProps, 'draft' | 'put' | 'locked'> & { readonly step: string },
): ReactElement {
  const { step, draft, put, locked } = props;
  return (
    <li>
      <span data-draft-step={step}>{step}</span>
      <button
        className="btn"
        type="button"
        aria-label={`Remove ${step}`}
        disabled={locked}
        onClick={() => {
          put({ steps: draft.steps.filter((other) => other !== step) });
        }}
      >
        ×
      </button>
    </li>
  );
}

/** A task created with parts refused after it: named, and a door to the task (never a second create). */
export function Missed(props: {
  readonly taskKey: string;
  readonly parts: readonly string[];
  readonly onOpen: (key: string) => void;
}): ReactElement {
  return (
    <>
      <p className="card__sub" role="status" data-draft-missed>
        Created {props.taskKey}; not added: {props.parts.join(', ')}. Add them on the task.
      </p>
      <button
        className="btn btn--primary"
        type="button"
        data-draft="open-created"
        onClick={() => {
          props.onOpen(props.taskKey);
        }}
      >
        Open the task
      </button>
    </>
  );
}
