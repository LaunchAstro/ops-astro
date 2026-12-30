// SPDX-License-Identifier: AGPL-3.0-only
//
// `onboarding.read`'s answer (#4199): one client's onboarding and its steps, in template order.

export interface OnboardingStepView {
  readonly key: string;
  /** The step is this task; its title is the task's own. */
  readonly taskId: string;
  readonly title: string;
  readonly phase: string;
  /** An agent runs it, it needs a person, or it waits on the client. */
  readonly kind: 'agent' | 'person' | 'client';
  /** The keys of the steps it waits for. */
  readonly dependsOn: readonly string[];
  readonly state: 'blocked' | 'ready' | 'done' | 'stopped';
  /** How often it has failed; the second failure stops the onboarding. */
  readonly failures: number;
  /** Whose move a ready person or client step is, by their id in `team.list`. */
  readonly ownerPersonId: string | null;
  /** The last result written on its task, or null before the first. */
  readonly result: string | null;
}

export interface OnboardingView {
  readonly onboardingId: string;
  readonly templateKey: string;
  readonly templateVersion: number;
  readonly state: 'running' | 'stopped' | 'done';
  readonly steps: readonly OnboardingStepView[];
}

/** A template an onboarding may be started from, and what a start of it lays out. */
export interface OnboardingTemplateView {
  /** Sent to `onboarding.start` as `templateKey`. */
  readonly key: string;
  readonly version: number;
  readonly title: string;
  readonly phases: readonly string[];
  readonly tasks: number;
}

export interface OnboardingReadResult {
  readonly ok: true;
  readonly clientId: string;
  readonly clientName: string;
  /** Null for a client whose onboarding was never started. */
  readonly onboarding: OnboardingView | null;
  /** What this caller may start one from now (#4236); empty when they may not, or one exists. */
  readonly templates: readonly OnboardingTemplateView[];
  /** Whether this caller may record a step's result here (#4238); false unless it is running. */
  readonly mayRecord: boolean;
  /** Whether this caller may restart it (#4239); false unless it stopped. */
  readonly mayRestart: boolean;
}
