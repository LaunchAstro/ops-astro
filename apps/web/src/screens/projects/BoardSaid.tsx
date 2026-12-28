// SPDX-License-Identifier: AGPL-3.0-only
//
// What the board says about its changes, one line for each, so no refusal
// stands in front of another (#3798).
import { useState, type ReactElement } from 'react';
import type { AssignmentState } from '../task/assignment-custody.ts';
import { assignmentSaid } from './board-settlement.ts';

/**
 * The words for the row whose assignment last failed, read from where that
 * assignment stands now, and the settlement that names the row.
 */
export function useAssignmentSaid(state: AssignmentState): {
  readonly said: string | null;
  readonly onSettled: (refused: string | null, recordId?: string) => void;
} {
  const [failed, setFailed] = useState<string | null>(null);
  return {
    said: failed === null ? null : assignmentSaid(state.holds.get(failed)),
    onSettled: (refused, recordId) => setFailed(refused === null ? null : (recordId ?? null)),
  };
}

export function BoardSaid(props: { readonly words: readonly (string | null)[] }): ReactElement {
  const said = new Set(props.words.filter((words) => words !== null));
  return (
    <>
      {[...said].map((words) => (
        <p className="field__error" role="alert" data-board-refusal key={words}>
          {words}
        </p>
      ))}
    </>
  );
}
