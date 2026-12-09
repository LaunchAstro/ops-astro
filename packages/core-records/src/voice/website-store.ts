// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's website onboarding answers: a placeholder the next commit fills in.

import type { TenantQuery } from '../tenancy/database.ts';
import type { VoiceAnswerSave, VoiceAnswerSaved } from './answers-store.ts';
import type { WebsiteDefinition } from './website-definition.ts';

const notBuilt = (): never => {
  throw new Error('the website store is not built yet');
};
const notYet = (): Promise<never> =>
  Promise.reject(new Error('the website store is not built yet'));

export function websiteFields(
  _definition?: WebsiteDefinition,
): readonly { readonly key: string; readonly label: string }[] {
  return notBuilt();
}
export function installWebsiteType(_tx: TenantQuery): Promise<void> {
  return notYet();
}
export function saveWebsiteAnswer(
  _tx: TenantQuery,
  _save: VoiceAnswerSave,
): Promise<VoiceAnswerSaved> {
  return notYet();
}
