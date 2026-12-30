// SPDX-License-Identifier: AGPL-3.0-only
import type { VoiceAnswerView } from './views-client-record.ts';

export type HandoffForm = 'brand_voice' | 'website_onboarding';

export interface HandoffReference {
  readonly referenceId: string;
  readonly clientId: string;
  readonly originalName: string;
  readonly type: string;
  readonly byteCount: number;
  readonly digest: string;
  readonly status: 'ready';
  readonly kind: 'writing' | 'visual' | 'brand_asset' | 'other';
  readonly direction: 'keep' | 'partly' | 'move_away' | 'unsure';
  readonly currentFit: 'current' | 'dated' | 'moved_on' | 'unsure';
  readonly likes: string;
  readonly dislikes: string;
  readonly desiredChanges: string;
  readonly download: {
    readonly referenceId: string;
    readonly url: string;
    readonly method: 'GET';
    readonly expiresAt: string;
  };
}

/**
 * A ready file the hand-over gives no link for, by its name and with the reason in words: the store
 * holds another object than the one that was checked. While one stands here, `references` is not
 * every ready file. One such file never holds up the answers and the other files. A store that is
 * off or does not answer refuses the whole hand-over instead.
 */
export interface HandoffLeftOut {
  readonly referenceId: string;
  readonly originalName: string;
  readonly code: 'REFERENCE_NOT_READY';
  readonly reason: string;
}

export interface QuestionnaireHandoffResult {
  readonly ok: true;
  readonly handoff: {
    readonly clientId: string;
    readonly form: HandoffForm;
    readonly submission: {
      readonly submissionId: string;
      readonly version: string;
      readonly submittedBy: string;
      readonly submittedAt: string;
      readonly answers: Readonly<Record<string, VoiceAnswerView>>;
    };
    readonly references: readonly HandoffReference[];
    readonly leftOut: readonly HandoffLeftOut[];
    /** How many more files are still being checked. Never which: only its uploader sees such a file. */
    readonly beingChecked: number;
    /** Of what a brand voice pack is made from; absent for the website form (#2739). */
    readonly fingerprint?: string;
  };
}
