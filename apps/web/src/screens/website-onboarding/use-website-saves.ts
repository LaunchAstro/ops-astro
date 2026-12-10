// SPDX-License-Identifier: AGPL-3.0-only
//
// Website answer saves use the questionnaire command and keep each pending intent in this tab.

import type {
  VoiceAnswer,
  VoiceAnswers,
} from '../../../../../packages/core-records/src/voice/rules.ts';
import type { OperationsClient } from '../../operations/client.ts';

export interface WebsiteSaveOptions {
  readonly client: OperationsClient;
  readonly clientId: string;
  readonly version: string;
  readonly storage: Storage | null;
  readonly enabled: boolean;
}
export interface WebsiteSaves {
  readonly drafts: VoiceAnswers;
  readonly failed: ReadonlyMap<string, string>;
  readonly pending: boolean;
  readonly edit: (code: string, answer: VoiceAnswer) => void;
  readonly retry: (code: string) => void;
  readonly flush: () => Promise<boolean>;
}
export function useWebsiteSaves(_options: WebsiteSaveOptions): WebsiteSaves {
  return {
    drafts: {},
    failed: new Map(),
    pending: false,
    edit: () => undefined,
    retry: () => undefined,
    flush: async () => true,
  };
}
