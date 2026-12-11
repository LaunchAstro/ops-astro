// SPDX-License-Identifier: AGPL-3.0-only
import type { VoiceAnswerView } from '../../../core-wire/src/index.ts';
import { canonicalPayload } from '../../../core-digest/src/index.ts';
import { refuseCommand, type CommandRefusal } from '../commands/refusal.ts';

export interface HandoffSubmission {
  readonly submissionId: string;
  readonly version: string;
  readonly submittedAt: string;
  readonly submittedBy: string;
  readonly answers?: Readonly<Record<string, VoiceAnswerView>>;
}

export interface HandoffState {
  readonly version: string;
  readonly answers: Readonly<Record<string, VoiceAnswerView>>;
  readonly progress: { readonly ready: boolean };
  readonly submissions: readonly HandoffSubmission[];
}

export type SubmittedSnapshot = HandoffSubmission & {
  readonly answers: Readonly<Record<string, VoiceAnswerView>>;
};

export function submittedSnapshot(state: HandoffState): SubmittedSnapshot | CommandRefusal {
  const latest = state.submissions[0];
  if (latest === undefined) {
    return refuseCommand(
      'VOICE_NOT_SUBMITTED',
      [],
      ['Ask the client to submit this questionnaire.'],
    );
  }
  if (!state.progress.ready) {
    return refuseCommand(
      'VOICE_NOT_READY',
      [],
      ['Ask the client to complete and submit this questionnaire.'],
    );
  }
  if (
    latest.version !== state.version ||
    latest.answers === undefined ||
    canonicalPayload(latest.answers) !== canonicalPayload(state.answers)
  ) {
    return refuseCommand(
      'VOICE_ANSWERS_CHANGED',
      [],
      ['Ask the client to review their answers and submit again.'],
    );
  }
  return {
    submissionId: latest.submissionId,
    version: latest.version,
    submittedBy: latest.submittedBy,
    submittedAt: latest.submittedAt,
    answers: latest.answers,
  };
}
