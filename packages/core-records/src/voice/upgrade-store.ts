// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's brand voice answers moved to a later questionnaire release.

import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';

export interface VoiceUpgrade {
  readonly clientId: string;
  readonly toVersion: unknown;
  readonly actorId: string;
  readonly operationId: string;
}

export type VoiceUpgraded =
  | {
      readonly ok: true;
      readonly recordId: string;
      readonly revision: number;
      readonly fromVersion: string;
      readonly toVersion: string;
      readonly carried: number;
      readonly notCarried: number;
    }
  | { readonly ok: false; readonly refusal: CommandRefusal };

export async function upgradeVoiceAnswers(
  _tx: TenantQuery,
  _upgrade: VoiceUpgrade,
): Promise<VoiceUpgraded> {
  return await Promise.resolve({
    ok: false,
    refusal: refuseCommand('NOT_FOUND', ['clientId'], ['Not built.']),
  });
}
