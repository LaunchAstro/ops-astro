// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, timingSafeEqual } from 'node:crypto';
import { readBounded } from '../api/auth/factors.ts';
import {
  adminRequest,
  ADMIN_UNAVAILABLE,
  PROVIDER_TIME_HEADER,
  type AuthAdminAnswer,
  type AuthAdminRequest,
} from './protocol.ts';

export interface AuthAdminHandlerOptions {
  readonly secret: string;
  readonly run: (request: AuthAdminRequest) => Promise<AuthAdminAnswer>;
}

const digest = (value: string) => createHash('sha256').update(value).digest();
const answer = (result: AuthAdminAnswer, status: number) => {
  const { at, ...body } = 'at' in result ? result : { ...result, at: undefined };
  return Response.json(body, {
    status,
    headers: {
      'cache-control': 'private, no-store',
      ...(at === undefined ? {} : { [PROVIDER_TIME_HEADER]: at }),
    },
  });
};

/** The Edge Function's complete HTTP boundary. Neither failures nor logs carry request values. */
export function createAuthAdminHandler(
  options: AuthAdminHandlerOptions,
): (request: Request) => Promise<Response> {
  if (!/^[\w-]{43,128}$/u.test(options.secret))
    throw new Error('AUTH_ADMIN_SECRET is not a random caller secret.');
  const expected = digest(`Bearer ${options.secret}`);
  return async (request) => {
    if (request.method !== 'POST') return answer({ ok: false, code: 'REFUSED' }, 405);
    const bearer = request.headers.get('authorization') ?? '';
    if (bearer.length > 140 || !timingSafeEqual(digest(bearer), expected)) {
      return answer({ ok: false, code: 'REFUSED' }, 401);
    }
    try {
      const read = await readBounded(new Response(request.body), 1024, 5000);
      if ('fault' in read) return answer({ ok: false, code: 'REFUSED' }, 413);
      let body: unknown;
      try {
        body = JSON.parse(read.text);
      } catch {
        return answer({ ok: false, code: 'REFUSED' }, 400);
      }
      const parsed = adminRequest(body);
      if (parsed === undefined) return answer({ ok: false, code: 'REFUSED' }, 400);
      const result = await options.run(parsed);
      return answer(result, result.ok ? 200 : result.code === 'UNAVAILABLE' ? 503 : 403);
    } catch {
      return answer(ADMIN_UNAVAILABLE, 503);
    }
  };
}
