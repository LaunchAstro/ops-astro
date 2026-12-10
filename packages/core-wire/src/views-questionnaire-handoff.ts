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
  };
}
