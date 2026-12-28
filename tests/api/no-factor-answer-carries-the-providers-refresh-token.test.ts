// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: the account factor verify answers the new access token and never the provider's refresh token
//
// The provider's refresh token stays on the server: a person's factor verify
// through the account routes answers the new access token, its life and the
// other sessions ended, and not the refresh token the provider gave with them.
// The sign-in's code step answers its access token alone
// (`sign-in-code-step.test.ts`).

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import {
  act,
  closeRoutes,
  fresh,
  GOOD,
  openRoutes,
  world,
  type Reply,
} from './c59-factor-routes-world.ts';

let replies: Record<string, Reply> = { ...GOOD };

beforeAll(async () => {
  if (serverUrl === undefined) return;
  await openRoutes('norefresh', { replies: () => replies, saw: () => null });
}, 60_000);

afterEach(() => {
  replies = { ...GOOD };
});

afterAll(async () => {
  if (serverUrl === undefined) return;
  await closeRoutes();
});

describe.skipIf(serverUrl === undefined)('no factor answer carries a refresh token', () => {
  it('the account factor verify answers the new access token and not the provider’s refresh token', async () => {
    const token = await fresh(world.mia);
    expect((await act('enrol', token)).status).toBe(200);
    const verified = await act('verify', token, { code: '123456' });
    expect(verified.status, verified.text).toBe(200);
    expect(verified.body).toMatchObject({ accessToken: 'aal2-access-token' });
    expect(verified.body).not.toHaveProperty('refreshToken');
    expect(verified.text).not.toContain('refresh-token');
  });
});
