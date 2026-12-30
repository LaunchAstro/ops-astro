// SPDX-License-Identifier: AGPL-3.0-only
//
// The answers of `form.list` and `form.get` (#4204): forms made in the app and shown on a website.

import type {
  FormContent,
  FormNotice,
  FormSummary,
  FormVersionView,
} from '../../core-records/src/index.ts';

export type {
  FormContent,
  FormExtra,
  FormNotice,
  FormQuestion,
  FormState,
  FormSummary,
  FormVersionView,
} from '../../core-records/src/index.ts';

export interface FormView extends FormSummary {
  readonly draft: FormContent;
  /** The fields of the draft that still stop it from being published. */
  readonly missing: readonly string[];
  /** The newest first. */
  readonly versions: readonly FormVersionView[];
}

export interface FormListResult {
  readonly ok: true;
  readonly forms: readonly FormSummary[];
}

export interface FormGetResult {
  readonly ok: true;
  readonly form: FormView;
}

/** One question as a visitor meets it. The answer never says which are private. */
export interface OpenFormField {
  readonly key: string;
  readonly label: string;
  readonly kind: 'short' | 'long' | 'choice' | 'email' | 'phone';
  readonly required: boolean;
  readonly choices: readonly string[];
}

/** What the open address gives a listed website (#4208): what a visitor sees, and a pass. */
export interface OpenForm {
  readonly fields: readonly OpenFormField[];
  readonly notice: FormNotice;
  readonly contact: string;
  readonly thanks: string;
  /** Sent back with the message; good for two hours. */
  readonly pass: string;
  /** The shortest time from this answer to the message, in milliseconds. */
  readonly waitMs: number;
}
