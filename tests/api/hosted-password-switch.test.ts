// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createFunctionHandler } from '../../apps/api/function.ts';

describe('the hosted password route', () => {
  it('mounts with the narrow hosted caller credential and no provider admin key', async () => {
    const key = 'test/hosted-password@1';
    const serve = createFunctionHandler({
      DELEGATION_CREDENTIAL_KEY_ID: key,
      DELEGATION_CREDENTIAL_KEYS: `${key}:${randomBytes(32).toString('base64url')}`,
      DATABASE_URL: 'postgres://app:made-up@127.0.0.1:1/none',
      GOTRUE_URL: 'https://project.supabase.co/auth/v1',
      SERVED_HOST: 'ops.example.test',
      RECOVERY_BUSINESS_KEYS: 'none',
      PASSWORD_SET: 'on',
      AUTH_ADMIN_SECRET: randomBytes(32).toString('base64url'),
    });
    const response = await serve(
      new Request('https://ops.example.test/api/password/set', {
        method: 'POST',
        headers: { host: 'ops.example.test', 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'short', token: 'invalid' }),
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toStrictEqual({ code: 'PASSWORD_INVALID' });
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });
});
