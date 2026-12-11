// SPDX-License-Identifier: AGPL-3.0-only
//
// The sign-in provider's refresh grant: the session renewal's one
// call, made through the factor calls' one request to the provider
// (`factors.ts` requestGoTrue), whose address, limits and refusals it shares.

import type { FactorSession, ProviderAnswer } from '../../../packages/core-commands/src/index.ts';
import { isBoundedText, readBounded, requestGoTrue, type GoTrueFactorOptions } from './factors.ts';

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MAX_BYTES = 16 * 1024;

type Json = Readonly<Record<string, unknown>>;

/**
 * GoTrue's refresh grant: the kept refresh token for the session's next pair.
 * The same fixed destination, no redirect, time and size limits as the factor
 * calls, and no bearer: the refresh token is the credential, sent in the body
 * and nowhere else. A 400 is the provider refusing the token (a revoked or
 * spent session); any other answer unshaped is a fault, which ends nothing.
 * The answer's own words go nowhere.
 */
export function createGoTrueRefresh(
  options: GoTrueFactorOptions,
): (refreshToken: string) => Promise<ProviderAnswer<FactorSession>> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const request = requestGoTrue(options, timeoutMs);
  return async (refreshToken) => {
    if (!isBoundedText(refreshToken, 512)) return { ok: false, fault: 'refused' };
    const response = await request('POST', '/token?grant_type=refresh_token', undefined, {
      refresh_token: refreshToken,
    });
    if ('fault' in response) return { ok: false, fault: response.fault };
    const read = await readBounded(response, maxBytes, timeoutMs);
    if ('fault' in read) return { ok: false, fault: read.fault };
    // Only 400 says the refresh token is spent or unknown; a rate limit or a
    // refused project key (429, 401, 403) ends no session: no answer to judge.
    if (response.status === 400) return { ok: false, fault: 'refused' };
    if (!response.ok) return { ok: false, fault: 'unreachable' };
    let parsed: unknown;
    try {
      parsed = JSON.parse(read.text);
    } catch {
      return { ok: false, fault: 'malformed' };
    }
    return sessionOf(typeof parsed === 'object' && parsed !== null ? (parsed as Json) : {});
  };
}

/** A token: printable ASCII, so its characters are its bytes, `limit` at most. */
const isToken = (value: unknown, limit: number): value is string =>
  isBoundedText(value, limit) && /^[\u0021-\u007E]+$/u.test(value);

/**
 * A token answer shaped to the session it gives, or `malformed`: its tokens
 * within what the renewal's kept row holds, so nothing tries to keep more.
 */
function sessionOf(value: Json): ProviderAnswer<FactorSession> {
  const access = value['access_token'];
  const refresh = value['refresh_token'];
  const expiresIn = value['expires_in'];
  if (
    !isToken(access, 8192) ||
    !isToken(refresh, 512) ||
    !Number.isSafeInteger(expiresIn) ||
    (expiresIn as number) <= 0
  ) {
    return { ok: false, fault: 'malformed' };
  }
  return {
    ok: true,
    value: { accessToken: access, refreshToken: refresh, expiresIn: expiresIn as number },
  };
}
