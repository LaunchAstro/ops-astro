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
  kind: ['Writing', 'Visual', 'Brand asset', 'Other'],
  direction: ['Keep', 'Partly keep', 'Move away', 'Unsure'],
  currentFit: ['Current', 'Dated', 'Moved on', 'Unsure'],
} as const;

export const noteLabels: Readonly<Record<NoteField, string>> = {
  kind: 'Kind',
  direction: 'Direction',
  currentFit: 'Current fit',
  likes: 'What you like',
  dislikes: 'What you dislike',
  desiredChanges: 'Desired changes',
};

const words = (value: string) => (value === 'partly' ? 'Partly keep' : value.replaceAll('_', ' '));

export function ReadOnlyNotes(props: { readonly notes: ReferenceNotes }): ReactElement {
  return (
    <dl className="clbook__answers">
      {(Object.keys(noteLabels) as NoteField[]).map((field) => (
        <div key={field}>
          <dt>{noteLabels[field]}</dt>
          <dd>
            {(['kind', 'direction', 'currentFit'].includes(field)
              ? words(props.notes[field])
              : props.notes[field]) || 'Not set'}
          </dd>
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
      {(['kind', 'direction', 'currentFit'] as const).map((field) => (
        <Select
          key={field}
          label={noteLabels[field]}
          value={props.notes[field]}
          disabled={props.disabled}
          options={choices[field].map((label) => ({
            value: label === 'Partly keep' ? 'partly' : label.toLowerCase().replaceAll(' ', '_'),
            label,
          }))}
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
