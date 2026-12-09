// SPDX-License-Identifier: AGPL-3.0-only
//
// The password-set route's own switch.

import type { BusinessId } from '../../packages/core-records/src/index.ts';
import type { PasswordSetOptions } from './password-set.ts';

export const PASSWORD_SET_SETTING = 'PASSWORD_SET';
export const PASSWORD_SET_CREDENTIALS_SETTING = 'PASSWORD_SET_CREDENTIALS_FILE';

export type PasswordSetSettings =
  | { readonly kind: 'off' }
  | {
      readonly kind: 'on';
      readonly credentialsFile: string;
      readonly origin: string;
      readonly base: string;
    }
  | { readonly kind: 'invalid'; readonly problem: string };

export function passwordSetSettings(
  _environment: Readonly<Record<string, string | undefined>>,
): PasswordSetSettings {
  return { kind: 'off' };
}

export async function startPasswordSet(
  _settings: Extract<PasswordSetSettings, { kind: 'on' }>,
  _businesses: () => Promise<readonly BusinessId[]>,
): Promise<{ readonly passwordSet: PasswordSetOptions; readonly stop: () => Promise<void> }> {
  return await Promise.reject(new Error('not yet'));
}
