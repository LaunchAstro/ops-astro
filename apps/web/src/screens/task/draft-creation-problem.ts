// SPDX-License-Identifier: AGPL-3.0-only
import type { DraftEditorProps, useKeptDraft } from './draft-editor.ts';
import { draftProblem, normaliseDraftDescription } from './task-draft.ts';

export function draftCreationProblem(
  props: DraftEditorProps,
  kept: ReturnType<typeof useKeptDraft>,
): string | null {
  const problem = draftProblem(props.storage, props.person);
  if (problem !== null) return problem;
  if (kept.attempt === null) {
    const status = kept.descriptionStatus.current;
    if (status.saving || status.dirty)
      return 'Save the description before creating the task (Ctrl or Cmd+Enter).';
    const description = normaliseDraftDescription(kept.draft);
    if (!description.ok) return description.reason;
    if (!status.valid) return status.reason ?? 'Correct the description before creating the task.';
  }
  if (kept.draft.title.trim() !== '') return null;
  kept.name.current?.focus();
  return 'Name the new task first.';
}
