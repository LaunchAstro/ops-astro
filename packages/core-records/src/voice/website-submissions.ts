// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's website onboarding submissions: a placeholder the next commit fills in.

import type { TenantQuery } from '../tenancy/database.ts';
import type { VoiceSubmit, VoiceSubmitted } from './submissions-store.ts';

export function submitWebsiteQuestionnaire(
  _tx: TenantQuery,
  _submit: VoiceSubmit,
): Promise<VoiceSubmitted> {
  return Promise.reject(new Error('website submissions are not built yet'));
}
