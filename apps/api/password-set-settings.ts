// SPDX-License-Identifier: AGPL-3.0-only
//
// The password-set route's own switch (`PASSWORD_SET`), read by the API
// server's `main()`. Unset, the route is not mounted. `on` mounts it, with a
// custody process holding the login provider's service key from the file
// `PASSWORD_SET_CREDENTIALS_FILE` names: only custody's child reads that
// file, so this process never holds the key. Custody's one destination is the
// issuer's origin and its one route the provider's admin update of one user,
// under the issuer's own path: a hosted gateway serves it under `/auth/v1`, a
// direct server at its root. Any other value, `on` without a file that
// exists, or an issuer that is neither https nor loopback http, stops the
// server, naming the setting and never a value.
//
// The hosted function never holds the provider's service key
// (`held-elsewhere.ts`); its switch uses the Edge Function (`hosted-auth.ts`).

import { existsSync } from 'node:fs';
import {
  AUTH_UPDATE_USER_PASSWORD,
  authPasswordAdapter,
  catalogue,
} from '../../packages/core-connectors/src/index.ts';
import { startCustody, type Broker } from '../../packages/core-custody/src/index.ts';
import type { BusinessId } from '../../packages/core-records/src/index.ts';
import type { PasswordSetOptions } from './password-set.ts';

export const PASSWORD_SET_SETTING = 'PASSWORD_SET';
export const PASSWORD_SET_CREDENTIALS_SETTING = 'PASSWORD_SET_CREDENTIALS_FILE';

export type PasswordSetSettings =
  | { readonly kind: 'off' }
  | {
      readonly kind: 'on';
      readonly credentialsFile: string;
      /** The issuer's origin, custody's one destination. */
      readonly origin: string;
      /** The issuer's path, under which the provider's admin routes are served; '' at its root. */
      readonly base: string;
    }
  | { readonly kind: 'invalid'; readonly problem: string };

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** The issuer's origin and path, or undefined unless it is https or loopback http. */
function issuerParts(issuer: string | undefined): { origin: string; base: string } | undefined {
  if (issuer === undefined || !URL.canParse(issuer)) return undefined;
  const url = new URL(issuer);
  const allowed =
    url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
  if (!allowed || url.username !== '' || url.password !== '' || url.search !== '') return undefined;
  return { origin: url.origin, base: url.pathname.replace(/\/+$/u, '') };
}

export function passwordSetSettings(
  environment: Readonly<Record<string, string | undefined>>,
): PasswordSetSettings {
  const value = environment[PASSWORD_SET_SETTING];
  if (value === undefined || value === '') return { kind: 'off' };
  if (value !== 'on') {
    return { kind: 'invalid', problem: `${PASSWORD_SET_SETTING} must be on or unset.` };
  }
  const credentialsFile = environment[PASSWORD_SET_CREDENTIALS_SETTING] ?? '';
  if (credentialsFile === '' || !existsSync(credentialsFile)) {
    return {
      kind: 'invalid',
      problem: `${PASSWORD_SET_SETTING}=on needs ${PASSWORD_SET_CREDENTIALS_SETTING} naming a file that exists.`,
    };
  }
  const parts = issuerParts(environment['GOTRUE_URL']);
  if (parts === undefined) {
    return {
      kind: 'invalid',
      problem: `${PASSWORD_SET_SETTING}=on needs GOTRUE_URL as https, or http on loopback.`,
    };
  }
  return { kind: 'on', credentialsFile, ...parts };
}

/** The catalogued update's request, under the issuer's own path. */
function adapterUnder(base: string) {
  return (values: Readonly<Record<string, string>>) => {
    const request = authPasswordAdapter(values);
    // The adapter's path ends in the user's id, which it has checked is a UUID.
    const id = request.path.slice(request.path.lastIndexOf('/') + 1);
    return { ...request, path: `${base}/admin/users/${id}` };
  };
}

/**
 * Custody holding the provider's service key for the issuer alone, and the route's options: the
 * deployment's businesses and a broker cataloguing `auth.update_user_password`. `stop` ends custody.
 */
export async function startPasswordSet(
  settings: Extract<PasswordSetSettings, { kind: 'on' }>,
  businesses: () => Promise<readonly BusinessId[]>,
): Promise<{ readonly passwordSet: PasswordSetOptions; readonly stop: () => Promise<void> }> {
  const custody = await startCustody({
    credentialsFile: settings.credentialsFile,
    destinations: [
      {
        key: 'auth',
        origin: settings.origin,
        post: false,
        routes: [{ method: 'PUT', path: `${settings.base}/admin/users/*` }],
      },
    ],
  });
  const broker: Broker = {
    custody,
    operations: catalogue([AUTH_UPDATE_USER_PASSWORD]),
    providers: new Map([
      ['supabase_auth_password', { build: adapterUnder(settings.base), price: () => 0 }],
    ]),
    routes: [
      {
        key: 'auth',
        reach: 'cloud',
        provider: 'supabase_auth_password',
        credentialRef: 'auth_key',
        credentialKind: 'api_key',
        installation: 'here',
        ceiling: 4,
      },
    ],
    installation: 'here',
    audit: async () => {
      await Promise.resolve();
    },
  };
  return { passwordSet: { businesses, broker }, stop: async () => await custody.stop() };
}
