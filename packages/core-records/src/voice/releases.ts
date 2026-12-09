// SPDX-License-Identifier: AGPL-3.0-only
//
// The questionnaire release registry: every released definition kept, looked up by its version,
// one current per form, and the carry of a client's answers from one release to a later one.

import type { VoiceDefinition } from './definition.ts';
import type { VoiceAnswers } from './rules.ts';

export const BRAND_VOICE_FORM = 'brand-voice';

export interface ReleaseMapping {
  readonly from: string;
  readonly options: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export interface QuestionnaireRelease {
  readonly form: string;
  readonly version: string;
  readonly definition: VoiceDefinition;
  readonly mapping: ReleaseMapping | null;
}

export interface ReleaseToRegister {
  readonly form: string;
  readonly definition: VoiceDefinition;
  readonly mapping?: ReleaseMapping;
  readonly current?: boolean;
}

export type UpgradeRefusal = 'unknown-version' | 'not-newer' | 'not-reachable';

export type VoiceUpgradePlan =
  | { readonly ok: true; readonly steps: readonly QuestionnaireRelease[] }
  | { readonly ok: false; readonly reason: UpgradeRefusal };

export type VoiceCarry =
  | {
      readonly ok: true;
      readonly answers: VoiceAnswers;
      readonly carried: readonly string[];
      readonly notCarried: readonly string[];
    }
  | { readonly ok: false; readonly reason: UpgradeRefusal };

const notBuilt = (): never => {
  throw new Error('questionnaire releases: not built');
};

export function registerQuestionnaireRelease(_release: ReleaseToRegister): QuestionnaireRelease {
  return notBuilt();
}

export function questionnaireRelease(
  _form: string,
  _version: string,
): QuestionnaireRelease | undefined {
  return notBuilt();
}

export function currentQuestionnaireRelease(_form: string): QuestionnaireRelease {
  return notBuilt();
}

export function planVoiceUpgrade(_form: string, _from: string, _to: string): VoiceUpgradePlan {
  return notBuilt();
}

export function carryVoiceAnswers(
  _form: string,
  _from: string,
  _to: string,
  _answers: VoiceAnswers,
): VoiceCarry {
  return notBuilt();
}
