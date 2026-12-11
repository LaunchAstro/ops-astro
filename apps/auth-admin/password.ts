// SPDX-License-Identifier: AGPL-3.0-only
import { withinDeadline } from './deadline.ts';
import { readBounded } from '../api/auth/factors.ts';
import type { LoginPasswordSet } from '../../packages/core-custody/src/broker-login-password.ts';

/** One fixed provider, one user's password alone. The privileged key stays in the Edge Function. */
export function providerPassword(
  issuer: string,
  key: string,
  send: typeof fetch = globalThis.fetch,
): (subject: string, password: string) => Promise<LoginPasswordSet> {
  const base = new URL(issuer);
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && base.hostname === '127.0.0.1')) {
    throw new Error('GOTRUE_URL must use TLS or loopback.');
  }
  if (base.username !== '' || base.password !== '' || base.search !== '' || base.hash !== '') {
    throw new Error('GOTRUE_URL must name only the provider.');
  }
  return async (subject, password) => {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(subject)) return 'fault';
    const url = new URL(`${base.pathname.replace(/\/+$/u, '')}/admin/users/${subject}`, base);
    return await withinDeadline<LoginPasswordSet>(10_000, 'fault', async (signal) => {
      const response = await send(url, {
        method: 'PUT',
        redirect: 'error',
        signal,
        headers: {
          authorization: `Bearer ${key}`,
          apikey: key,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ password }),
      });
      if (response.status === 422) return 'refused';
      const read = await readBounded(response, 16 * 1024, 10_000);
      if (!response.ok || 'fault' in read) return 'fault';
      const body: unknown = JSON.parse(read.text);
      let echoed = false;
      const remaining = read.text.replaceAll(/"(?:[^"\\]|\\.)*"/gu, (literal) => {
        const value = JSON.parse(literal) as string;
        if (value === subject) return '""';
        echoed ||= value.includes(password);
        return literal;
      });
      if (echoed || remaining.includes(password)) return 'fault';
      if (typeof body !== 'object' || body === null || Array.isArray(body)) return 'fault';
      return (body as Record<string, unknown>)['id'] === subject ? 'set' : 'fault';
    });
  };
}
