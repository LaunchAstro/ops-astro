// SPDX-License-Identifier: AGPL-3.0-only
import { useState, type ReactElement } from 'react';
import { canonicaliseRichText } from '../../../../../packages/core-wire/src/index.ts';
import { RichTextEditorLazy, RichTextView, type RichTextDraftStatus } from '@launchastro/ui';
import { DraftField } from './DraftField.tsx';
import type { TaskDraft } from './task-draft.ts';

export interface DraftDescriptionProps {
  readonly draft: TaskDraft;
  readonly put: (next: Partial<TaskDraft>) => void;
  /** The draft stays read-only until Create settles. */
  readonly locked: boolean;
  readonly onDescriptionStatus?: (status: RichTextDraftStatus) => void;
}

/** Unsaved description changes stay in the local draft and block Create. */
export function DraftDescription(props: DraftDescriptionProps): ReactElement {
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(props.draft.description);
  if (editing && !props.locked)
    return (
      <RichTextEditorLazy
        value={saved}
        surface="description"
        ariaLabel="Description"
        onDraftChange={(value, status) => {
          if (value !== props.draft.description) props.put({ description: value });
          props.onDescriptionStatus?.(status);
        }}
        onSave={(value) => {
          props.put({ description: value });
          setSaved(value);
          return Promise.resolve();
        }}
        onCancel={() => {
          const checked = canonicaliseRichText(saved, 'description');
          props.onDescriptionStatus?.({
            dirty: false,
            valid: checked.ok,
            saving: false,
            ...(checked.ok ? {} : { reason: checked.reason }),
          });
          setEditing(false);
        }}
      />
    );
  return (
    <DraftField id="panel-draft-description" label="Description" wide>
      <button
        id="panel-draft-description"
        type="button"
        className="dtp__action"
        disabled={props.locked}
        aria-label="Edit description"
        onClick={() => {
          setSaved(props.draft.description);
          setEditing(true);
        }}
      >
        Edit
      </button>
      <RichTextView source={props.draft.description} audience="team" />
    </DraftField>
  );
}
