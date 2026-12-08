// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's brand voice submissions: not built yet.

import type { CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';

export interface VoiceSubmit {
  readonly clientId: string;
  readonly actorId: string;
  readonly operationId: string;
}

export type VoiceSubmitted =
  | {
      readonly ok: true;
      readonly submissionId: string;
      readonly recordId: string;
      readonly version: string;
    }
  | { readonly ok: false; readonly refusal: CommandRefusal };

export function submitVoiceQuestionnaire(
  _tx: TenantQuery,
  _submit: VoiceSubmit,
): Promise<VoiceSubmitted> {
  return Promise.reject(new Error('submitVoiceQuestionnaire: not built'));
}
