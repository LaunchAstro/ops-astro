// SPDX-License-Identifier: AGPL-3.0-only
//
// What a form made in the app holds (#4151, #4204), and what its list and its page are told.
// Types only; `core-wire` shows the same to the screens (`views-forms.ts`).

/** A question of the form's own. `private`: its answers go to those who may see money matters. */
export interface FormQuestion {
  readonly key: string;
  readonly label: string;
  readonly kind: 'short' | 'long' | 'choice';
  readonly required: boolean;
  readonly private: boolean;
  /** Two or more for a `choice`, none otherwise. */
  readonly choices: readonly string[];
}

/** Whether a question every form may ask is asked. Name, email and message always are. */
export type FormExtra = 'off' | 'optional' | 'required';

/** The privacy notice, each part in the owner's words. */
export interface FormNotice {
  readonly collector: string;
  readonly purpose: string;
  readonly sharedWith: string;
  readonly overseas: string;
  readonly access: string;
  readonly policyUrl: string;
}

/** All that a visitor meets, and the websites that may show it. A draft's texts may be empty. */
export interface FormContent {
  readonly extras: {
    readonly phone: FormExtra;
    readonly business: FormExtra;
    readonly interest: FormExtra;
  };
  readonly questions: readonly FormQuestion[];
  readonly notice: FormNotice;
  /** Exact https addresses, as a browser names a page's origin. */
  readonly websites: readonly string[];
  /** An email address or a phone number, for when the form can't be sent. */
  readonly contact: string;
  readonly thanks: string;
}

export type FormState = 'draft' | 'published' | 'closed';

export interface FormSummary {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly state: FormState;
  /** The draft's, which a save and a publish name. */
  readonly revision: number;
  /** The draft holds something that isn't published. */
  readonly unpublished: boolean;
  /** Where the published version may be shown; none before the first. */
  readonly websites: readonly string[];
  readonly lastEnquiryAt: string | null;
}

export interface FormVersionView {
  readonly id: string;
  readonly number: number;
  readonly name: string;
  readonly publishedAt: string;
  readonly content: FormContent;
}
