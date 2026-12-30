// SPDX-License-Identifier: AGPL-3.0-only
//
// The Team tab shows the description. The Agent tab always shows the brief,
// even when empty (MP-4-7, CS-4.23, CS-4.24, DP-34, DP-35).
//
// DescriptionField handles rich text in the panel and on the split page.
// Both read views use sans. Only the panel's raw Markdown brief uses mono (R60).

import { useState, type KeyboardEvent, type ReactElement } from 'react';
import { Empty, RichTextView } from '@launchastro/ui';
import { submitEdit } from '../../records/submit.ts';
import { useCommand } from '../../records/use-command.ts';
import { briefFacts } from './brief-facts.ts';
import { useFieldId } from './field-ids.ts';
import { DescriptionField, type TextFieldProps } from './DescriptionField.tsx';

export { DescriptionField, type TextFieldProps };

// Older task reads can omit `agentBrief`.
const blank = (text: string | null | undefined): boolean => (text ?? '').trim() === '';

/** The Team side's description on the page (TT-01). */
export function DescriptionSection(props: { readonly description: string | null }): ReactElement {
  return (
    <section className="sb__sect" data-writing="description">
      <div className="sb__sh">
        <span className="sb__k">Description</span>
      </div>
      {blank(props.description) ? (
        <Empty look="inline" title="No description on this one yet." />
      ) : (
        <div data-task-description="">
          <RichTextView audience="team" source={props.description ?? ''} />
        </div>
      )}
    </section>
  );
}

/** The Agent side's brief on the page, and what was asked for (TA-10, TA-11). */
export function BriefSection(props: { readonly brief: string | null }): ReactElement {
  const facts = briefFacts(props.brief);
  return (
    <>
      <section className="sb__sect" data-writing="brief">
        <div className="sb__sh">
          <span className="sb__k">Agent brief</span>
        </div>
        {blank(props.brief) ? (
          <p className="sbempty">No brief has been written for this task yet.</p>
        ) : (
          <RichTextView audience="team" source={props.brief ?? ''} />
        )}
      </section>
      {facts.length === 0 ? null : (
        <section className="sb__sect" data-writing="asked-for">
          <div className="sb__sh">
            <span className="sb__k">What was asked for</span>
            <span className="sbact__meta">read from the brief above · not a second copy</span>
          </div>
          <div className="sout__box">
            {facts.map((fact) => (
              <div key={fact.key} className="sout__row">
                <span className="tf__k">{fact.key}</span>
                <span className="tt__prose">{fact.value}</span>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function useBriefEdit(props: TextFieldProps) {
  const [saved, setSaved] = useState(props.value ?? '');
  const [text, setText] = useState(saved);
  const [base, setBase] = useState(props.revision);
  const command = useCommand();

  // An unsaved brief keeps both its text and the revision it was based on.
  if (props.revision > base && text === saved && !command.busy) {
    setBase(props.revision);
    setSaved(props.value ?? '');
    setText(props.value ?? '');
  }

  const save = (): void => {
    if (text === saved || (blank(text) && blank(saved))) return;
    command.run(
      () =>
        submitEdit(props.client, {
          command: 'task.update',
          recordId: props.recordId,
          expectedRevision: base,
          fields: { agent_brief: blank(text) ? null : text },
        }),
      (settlement) => {
        if (settlement.kind !== 'ok') return;
        setSaved(text);
        // The next edit can start before the panel reads the task again.
        setBase(settlement.value.revision);
        props.onSaved();
      },
    );
  };

  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Escape') {
      setText(saved);
      command.reset();
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      save();
    }
  };

  return { text, because: command.because, busy: command.busy, onChange: setText, save, onKey };
}

export function BriefField(props: TextFieldProps): ReactElement {
  const edit = useBriefEdit(props);
  const id = useFieldId()('task-brief');
  return (
    <div className="field">
      <label className="tf__k" htmlFor={id}>
        Agent brief
      </label>
      <textarea
        id={id}
        className="tf__ta tf__ta--md"
        data-writing="brief"
        rows={10}
        placeholder="The pre-prompt an agent boots on — write it here."
        disabled={edit.busy}
        value={edit.text}
        onChange={(event) => edit.onChange(event.target.value)}
        onBlur={edit.save}
        onKeyDown={edit.onKey}
      />
      {edit.because === null ? null : (
        <p className="field__error" role="alert" data-voice="input-wrong">
          {edit.because}
        </p>
      )}
    </div>
  );
}
