// SPDX-License-Identifier: AGPL-3.0-only

import type { ClientPrivacyView } from './views-client.ts';

export interface ClientAiRequestView {
  readonly id: string;
  readonly enabled: boolean;
  readonly outcome:
    'applied' | 'LOCAL_MODEL_REQUIRED' | 'PROVIDER_NOT_ASSESSED' | 'CLIENT_HANDLES_HEALTH';
  readonly requestedOn: string;
  readonly recordedAt: string;
  readonly requestedBy?: string;
  readonly requestedByName?: string;
  readonly requestLink?: string;
}

export interface ClientAiPermissionResult {
  readonly ok: true;
  readonly permission: ClientPrivacyView & {
    readonly archived: boolean;
    readonly canChange: boolean;
    readonly requests: readonly ClientAiRequestView[];
  };
}
