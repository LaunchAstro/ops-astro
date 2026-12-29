// SPDX-License-Identifier: AGPL-3.0-only
import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { BusinessId, Database } from '../../packages/core-records/src/index.ts';
import { requestPasswordReset } from '../../packages/core-custody/src/password-reset-request.ts';

/** The one email a signed-out body holds, trimmed; nothing for any other body. */
export async function emailOf(sent: Pick<Body, 'json'>): Promise<string | undefined> {
  try {
    const body: unknown = await sent.json();
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
    const fields = body as Record<string, unknown>;
    const email = fields['email'];
    if (Object.keys(fields).length !== 1 || typeof email !== 'string') return undefined;
    const trimmed = email.trim();
    return trimmed.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(trimmed)
      ? trimmed
      : undefined;
  } catch {
    return undefined;
  }
}

/** No cookie, session or account fact is returned from this public route. */
export function mountPasswordRequest(
  server: Hono,
  database: Database,
  businesses: () => Promise<readonly BusinessId[]>,
): void {
  server.post(
    '/api/password/request',
    bodyLimit({
      maxSize: 512,
      onError: (context) => context.json({ code: 'RESET_TOO_LARGE' }, 413),
    }),
    async (context) => {
      context.header('Cache-Control', 'no-store');
      const email = await emailOf(context.req.raw);
      if (email === undefined) return context.json({ code: 'RESET_MALFORMED' }, 400);
      try {
        await requestPasswordReset(database, await businesses(), email);
        return context.json({ requested: true }, 200);
      } catch {
        return context.json({ code: 'RESET_UNAVAILABLE' }, 503);
      }
    },
  );
}
