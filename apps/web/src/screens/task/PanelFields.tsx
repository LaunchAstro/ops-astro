// SPDX-License-Identifier: AGPL-3.0-only
//
// The dock task panel's field edits (MP-4-8): the name, the assignee, the due
// date (`PanelDue.tsx`) and the estimate; no project (#2585), and no stage or
// category (tags group the work now; the stored values are left as they are);
// the status `StatusField.tsx`, the client and its duplicate `ClientField.tsx`
// (reads through `client-seam.ts`) and the tags `TagField.tsx` (MP-4-11).
//
// **Each field through its own command, at the revision the panel read.** The
// name, the due date and the estimate go out through `task.update`
// (`task:write`), naming only the field changed, and the assignee through
// `task.assign` (`task:assign`). A change that lands asks the
// host to count it (`onChanged`), so the panel and the page read the task
// again and draw what the server holds; a refusal is quoted in the server's
// words and nothing is drawn as changed.
//
// **A control's Escape is the control's.** The name edit's Escape ends the
// edit; the picker marks its own handled (TR-A3-3).

import { StyledSelect } from '@launchastro/ui';
import { useState, type KeyboardEvent, type ReactElement } from 'react';
import type { OperationsClient } from '../../operations/client.ts';
import type {
  InternalTaskDetail as Task,
  TaskStateView,
} from '../../../../../packages/core-wire/src/index.ts';
import { AssigneeField } from './AssigneeField.tsx';
import { useFieldWrite } from './panel-field-write.ts';
import { useFieldId } from './field-ids.ts';
import { useHoldTaskRead } from './held-operations.ts';
import { ESTIMATE_CHOICES, estimateWords } from './estimates.ts';
import { DueField } from './PanelDue.tsx';
import { TagField } from './TagField.tsx';
import { useTaskAssignment } from './assignment-context.tsx';
import { AssignmentRecovery } from './AssignmentRecovery.tsx';
import { AssignToAI } from './AssignToAI.tsx';
import { StatusField } from './StatusField.tsx';
import { ClientField } from './ClientField.tsx';
import type { ClientSeams } from './client-seam.ts';
import { PageLink } from './PageLink.tsx';

export interface PanelFieldsProps extends ClientSeams {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly task: Task;
  /** The business's task states `task.read` sent, the Status select's choices. */
  readonly states?: readonly TaskStateView[];
  readonly onChanged: () => void;
}

const Refusal = (props: { readonly because: string | null }): ReactElement | null =>
  props.because === null ? null : (
    <p className="field__error" role="alert">
      {props.because}
    </p>
  );

// The name typed, at the revision Rename opened at; a name sent is kept for this task until stored,
// so Rename reopens on it, even while awaited (Enter waits); stale asks a re-read (#1456). While one
// is open or kept the task page stays drawn through its rereads, which would drop it (#3438).
function useRename(props: Omit<PanelFieldsProps, 'grantKey'>) {
  const { task } = props;
  const { busy, because, write } = useFieldWrite(props);
  const [draft, setDraft] = useState<{ text: string; revision: number } | null>(null);
  const [unsaved, setUnsaved] = useState<{ taskId: string; text: string } | null>(null);
  const kept = unsaved?.taskId === task.id ? unsaved.text : null;
  useHoldTaskRead(draft !== null || kept !== null);
  const open = (): void => setDraft({ text: kept ?? task.title ?? '', revision: task.revision });
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Escape') {
      setDraft(null);
      setUnsaved(null);
    } else if (event.key === 'Enter' && draft !== null) {
      event.preventDefault();
      if (busy) return;
      const name = draft.text.trim();
      setDraft(null);
      setUnsaved(null);
      if (name !== '' && name !== task.title) {
        setUnsaved({ taskId: task.id, text: name });
        write('task.update', { title: name }, draft.revision, (settlement) => {
          if (settlement.kind === 'ok') setUnsaved(null);
          if (settlement.kind === 'stale') props.onChanged();
        });
      }
    }
  };
  return { because, draft, setDraft, open, onKeyDown };
}

/** The task's name in the panel head, edited in place: Enter saves, Escape leaves it. */
export function PanelName(props: Omit<PanelFieldsProps, 'grantKey'>): ReactElement {
  const { task } = props;
  const { because, draft, setDraft, open, onKeyDown } = useRename(props);
  const id = useFieldId()('panel-field-name');
  return (
    <>
      {draft === null ? (
        <button
          className="sb__name"
          type="button"
          data-panel-field="name"
          title="Rename"
          onClick={open}
        >
          {task.title}
        </button>
      ) : (
        <input
          id={id}
          className="sb__name"
          aria-label="Task name"
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- the person pressed the name to edit it
          autoFocus
          value={draft.text}
          onChange={(event) => setDraft({ ...draft, text: event.target.value })}
          onKeyDown={onKeyDown}
        />
      )}
      <Refusal because={because} />
    </>
  );
}

export function PanelFields(props: PanelFieldsProps): ReactElement {
  const field = useFieldWrite(props);
  const assignment = useTaskAssignment(
    props.client,
    props.grantKey,
    props.task.id,
    props.onChanged,
  );
  return (
    <div className="dtp__fields">
      <div className="tf__row">
        <AssigneeField {...props} {...field} assignment={assignment} />
      </div>
      <div className="tf__row">
        <ClientField {...props} />
      </div>
      <div className="tf__row">
        <DueField {...props} {...field} />
      </div>
      <div className="tf__row">
        <EstimateField {...props} {...field} />
      </div>
      <FilingFields {...props} />
      <AssignToAI
        client={props.client}
        task={props.task}
        scope="panel"
        grantKey={props.grantKey}
        recovery={false}
        onChanged={props.onChanged}
      />
      <AssignmentRecovery
        custody={assignment.custody}
        hold={assignment.hold}
        recordId={props.task.id}
      />
      <Refusal because={field.because} />
    </div>
  );
}

type FieldProps = PanelFieldsProps & ReturnType<typeof useFieldWrite>;

/** The estimate, from the vocabulary; one stored off it stays among the choices as itself. */
function EstimateField(props: FieldProps): ReactElement {
  const id = useFieldId()('panel-field-estimate');
  const minutes = props.task.estimateMinutes ?? null;
  const choices =
    minutes === null || ESTIMATE_CHOICES.includes(minutes)
      ? ESTIMATE_CHOICES
      : [...ESTIMATE_CHOICES, minutes].toSorted((a, b) => a - b);
  return (
    <>
      <label className="tf__k" htmlFor={id}>
        Estimate
      </label>
      <StyledSelect
        id={id}
        className="input"
        disabled={props.busy}
        value={minutes === null ? '' : String(minutes)}
        onChange={(event) =>
          props.write('task.update', {
            estimated_minutes: event.target.value === '' ? null : Number(event.target.value),
          })
        }
      >
        <option value="">Not set</option>
        {choices.map((choice) => (
          <option key={choice} value={String(choice)}>
            {estimateWords(choice)}
          </option>
        ))}
      </StyledSelect>
    </>
  );
}

function FilingFields(props: PanelFieldsProps): ReactElement {
  const id = useFieldId()('panel-field-status');
  return (
    <>
      <div className="tf__row">
        <StatusField
          client={props.client}
          task={props.task}
          states={props.states ?? []}
          id={id}
          onChanged={props.onChanged}
        />
      </div>
      <div className="tf__row">
        <PageLink client={props.client} task={props.task} onChanged={props.onChanged} />
      </div>
      <TagField client={props.client} task={props.task} onChanged={props.onChanged} />
    </>
  );
}
