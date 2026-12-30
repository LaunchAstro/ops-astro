// SPDX-License-Identifier: AGPL-3.0-only
//
// ReadRow needs the client operands and reference answers without importing the rows themselves.

import type { ReferenceSummary, UploadsState } from '../../../core-records/src/index.ts';
import type { HandoffForm } from '../../../core-wire/src/index.ts';

export interface HandoffOperands {
  readonly clientId: string;
  readonly form: HandoffForm;
}

export interface ClientReadOperands {
  readonly 'record.get': { readonly recordId: string };
  readonly 'service.list': Readonly<Record<never, never>>;
  readonly 'client_tag.list': Readonly<Record<never, never>>;
  readonly 'reference.list': { readonly clientId: string };
  readonly 'reference.sign_read': { readonly referenceId: string };
  readonly 'questionnaire.get': {
    readonly clientId: string;
    readonly website: boolean;
    readonly snapshots: boolean;
    readonly history: boolean;
  };
  readonly 'client_login.get': { readonly clientId: string };
  readonly 'enquiry.list': { readonly clientId: string };
  readonly 'form.list': Readonly<Record<never, never>>;
  readonly 'form.get': { readonly formId: string };
  readonly 'onboarding.read': { readonly clientId: string };
  readonly 'client.ai_permission': { readonly clientId: string };
  readonly 'questionnaire.handoff': HandoffOperands;
  readonly 'voice_pack.get': { readonly clientId: string };
  readonly 'voice_pack.feedback': { readonly clientId: string };
  readonly 'voice_pack.page': { readonly pageId: string };
}

export type ReferenceListResult = {
  readonly ok: true;
  readonly clientId: string;
  /** Whether a new file can be sent now (#4004): off and paused say why the page offers none. */
  readonly uploads: UploadsState;
  readonly references: readonly ReferenceSummary[];
};

export type ReferenceSignedResult = {
  readonly ok: true;
  readonly referenceId: string;
  readonly url: string;
  readonly method: 'GET';
  readonly expiresAt: string;
};
