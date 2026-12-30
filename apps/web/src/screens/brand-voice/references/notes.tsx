// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactElement } from 'react';
import { Select, TextField } from '@launchastro/ui';

export interface ReferenceNotes {
  readonly kind: string;
  readonly direction: string;
  readonly currentFit: string;
  readonly likes: string;
  readonly dislikes: string;
  readonly desiredChanges: string;
}

export type NoteField = keyof ReferenceNotes;

const choices = {
  kind: { writing: 'Writing', visual: 'Visual', brand_asset: 'Brand asset', other: 'Other' },
  direction: { keep: 'Keep', partly: 'Partly keep', move_away: 'Move away', unsure: 'Unsure' },
  currentFit: { current: 'Current', dated: 'Dated', moved_on: 'Moved on', unsure: 'Unsure' },
} as const;
const choiceFields = ['kind', 'direction', 'currentFit'] as const;

export const noteLabels: Readonly<Record<NoteField, string>> = {
  kind: 'Kind',
  direction: 'Direction',
  currentFit: 'Current fit',
  likes: 'What you like',
  dislikes: 'What you dislike',
  desiredChanges: 'Desired changes',
};

/** What a field holds, a choice by the label it is chosen by. */
function shown(notes: ReferenceNotes, field: NoteField): string {
  const choice = choiceFields.find((held) => held === field);
  const label =
    choice && Object.entries(choices[choice]).find(([value]) => value === notes[field])?.[1];
  return label ?? notes[field];
}

export function ReadOnlyNotes(props: { readonly notes: ReferenceNotes }): ReactElement {
  return (
    <dl className="clbook__answers">
      {(Object.keys(noteLabels) as NoteField[]).map((field) => (
        <div key={field}>
          <dt>{noteLabels[field]}</dt>
          <dd>{shown(props.notes, field) || 'Not set'}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ReferenceNotesFields(props: {
  readonly notes: ReferenceNotes;
  readonly disabled: boolean;
  readonly onChange: (field: NoteField, value: string) => void;
}): ReactElement {
  return (
    <div className="stack">
      {choiceFields.map((field) => (
        <Select
          key={field}
          label={noteLabels[field]}
          value={props.notes[field]}
          disabled={props.disabled}
          options={Object.entries(choices[field]).map(([value, label]) => ({ value, label }))}
          onChange={(value) => props.onChange(field, value)}
        />
      ))}
      {(['likes', 'dislikes', 'desiredChanges'] as const).map((field) => (
        <TextField
          key={field}
          label={noteLabels[field]}
          value={props.notes[field]}
          disabled={props.disabled}
          multiline
          error={
            props.notes[field].length > 10000
              ? 'Use 10,000 characters or fewer. Your draft stays here until corrected.'
              : undefined
          }
          onChange={(value) => props.onChange(field, value)}
        />
      ))}
    </div>
  );
}
