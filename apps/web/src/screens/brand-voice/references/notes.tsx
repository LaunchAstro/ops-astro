// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactElement } from 'react';

export interface ReferenceNotes {
  readonly kind: string;
  readonly direction: string;
  readonly currentFit: string;
  readonly likes: string;
  readonly dislikes: string;
  readonly desiredChanges: string;
}

export type NoteField = keyof ReferenceNotes;

export function ReferenceNotesFields(_props: {
  readonly notes: ReferenceNotes;
  readonly disabled: boolean;
  readonly onChange: (field: NoteField, value: string) => void;
}): ReactElement | null {
  return null;
}
