// SPDX-License-Identifier: AGPL-3.0-only
import { withinDeadline } from '../auth-admin/deadline.ts';
import { readBounded } from './auth/factors.ts';
import {
  ADMIN_UNAVAILABLE,
  PROVIDER_TIME_HEADER,
  type AuthAdminAnswer,
  type AuthAdminRequest,
} from '../auth-admin/protocol.ts';

export type AuthAdminClient = (request: AuthAdminRequest) => Promise<AuthAdminAnswer>;

/** The endpoint is derived from the same issuer as sign-in, never from a request. */
export function createAuthAdminClient(
  issuer: string,
  secret: string,
  send: typeof fetch = globalThis.fetch,
): AuthAdminClient {
  const base = new URL(issuer);
  if (!/^[\w-]{43,128}$/u.test(secret))
    throw new Error('AUTH_ADMIN_SECRET must be a random caller secret.');
  if (
    base.protocol !== 'https:' ||
    base.username !== '' ||
    base.password !== '' ||
    base.search !== '' ||
    base.hash !== '' ||
    base.pathname !== '/auth/v1'
  ) {
    throw new Error('GOTRUE_URL must name the hosted HTTPS auth issuer.');
  }
  const endpoint = new URL('/functions/v1/auth-admin', base);
  return async (request) => {
    return await withinDeadline<AuthAdminAnswer>(25_000, ADMIN_UNAVAILABLE, async (signal) => {
      const response = await send(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
        body: JSON.stringify(request),
      });
      const read = await readBounded(response, 256, 5000);
      if ('fault' in read) return ADMIN_UNAVAILABLE;
      return parseAnswer(response, read.text);
    });
  };
}

function parseAnswer(response: Response, text: string): AuthAdminAnswer {
  const value: unknown = JSON.parse(text);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return ADMIN_UNAVAILABLE;
  const body = value as Record<string, unknown>;
  if (Object.keys(body).length !== 2) return ADMIN_UNAVAILABLE;
  if (
    response.ok &&
    body['ok'] === true &&
    ['done', 'made', 'taken'].includes(String(body['value']))
  ) {
    const done = body['value'] as 'done' | 'made' | 'taken';
    const at = done === 'done' ? response.headers.get(PROVIDER_TIME_HEADER) : null;
    return at === null ? { ok: true, value: done } : { ok: true, value: done, at };
  }
  if (
    response.status === 403 &&
    body['ok'] === false &&
    (body['code'] === 'PASSWORD_REFUSED' || body['code'] === 'REFUSED')
  ) {
    return { ok: false, code: body['code'] };
  }
  return ADMIN_UNAVAILABLE;
}
