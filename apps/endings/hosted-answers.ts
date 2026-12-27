// SPDX-License-Identifier: AGPL-3.0-only
//
// Whether the hosted function that takes a factor off at the sign-in service
// (`apps/auth-admin`) answers this worker (#4075). It is asked with this
// worker's own secret and a body that names no job: the function refuses that
// with 400 before it reaches a database or the provider, so nothing changes.
// A wrong secret is a 401, and a function that is missing or cannot start is
// neither. It does not show that the function's own two logins are good.

import { readBounded } from '../api/auth/factors.ts';

const WAIT_MS = 10_000;

export async function hostedAnswers(
  issuer: string,
  secret: string,
  send: typeof fetch = globalThis.fetch,
): Promise<boolean> {
  try {
    const answer = await send(new URL('/functions/v1/auth-admin', issuer), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(WAIT_MS),
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: '{}',
    });
    const read = await readBounded(answer, 256, 5000);
    return (
      answer.status === 400 && !('fault' in read) && read.text === '{"ok":false,"code":"REFUSED"}'
    );
  } catch {
    return false;
  }
}
