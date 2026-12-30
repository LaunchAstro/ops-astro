// SPDX-License-Identifier: AGPL-3.0-only
//
// The answers of `form.list` and `form.get` (#4204): forms made in the app and shown on a website.

import type { FormContent, FormSummary, FormVersionView } from '../../core-records/src/index.ts';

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
