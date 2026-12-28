// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: The password-set route's switch: off unset, on only with its credentials file and an https or loopback issuer, any other value stops the server naming the setting, the hosted function refuses it
//
// The password-set route's own switch. `PASSWORD_SET=on` mounts it in the
// API server, with custody holding the login provider's service key from the
// credentials file it names, for the issuer alone; off (unset) it is not
// mounted, and any other value, or on without its file, stops the server
// naming the setting and never a value. The hosted function never holds that
// key, so it refuses the switch at start. Off is asked of a running API over its
// own database too: it serves a signed-in person and does not offer the route.

import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFunctionHandler } from '../../apps/api/function.ts';
import {
  PASSWORD_SET_CREDENTIALS_SETTING,
  PASSWORD_SET_SETTING,
  passwordSetSettings,
} from '../../apps/api/password-set-settings.ts';
import { mountPasswordSet, PASSWORD_SET_PATH } from '../../apps/api/password-set.ts';
import { PREFIX } from '../../packages/core-wire/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  authorised,
  BUSINESS_KEY,
  createApiFixture,
  ISSUER,
  tokenFor,
  type ApiFixture,
} from './fixture.ts';

const folder = mkdtempSync(join(tmpdir(), 'password-set-switch-'));
const credentials = join(folder, 'credentials.json');
const MARKER = `servicekey-${randomBytes(12).toString('hex')}`;
writeFileSync(
  credentials,
  JSON.stringify([
    {
      ref: 'auth_key',
      destination: 'auth',
      account: 'auth-1',
      value: MARKER,
      kind: 'api_key',
      header: 'authorization',
    },
  ]),
  { mode: 0o600 },
);

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe('the password-set route switch', () => {
  it('is off when unset, and on only with its credentials file and the issuer', () => {
    expect(passwordSetSettings({ GOTRUE_URL: ISSUER })).toStrictEqual({ kind: 'off' });
    expect(
      passwordSetSettings({
        GOTRUE_URL: 'https://auth.example.test',
        [PASSWORD_SET_SETTING]: 'on',
        [PASSWORD_SET_CREDENTIALS_SETTING]: credentials,
      }),
    ).toStrictEqual({
      kind: 'on',
      credentialsFile: credentials,
      origin: 'https://auth.example.test',
      base: '',
    });
  });

  it("reads the provider's admin path from the issuer: a hosted gateway's prefix, a direct server's none", () => {
    const on = (issuer: string) =>
      passwordSetSettings({
        GOTRUE_URL: issuer,
        [PASSWORD_SET_SETTING]: 'on',
        [PASSWORD_SET_CREDENTIALS_SETTING]: credentials,
      });
    expect(on('https://project.supabase.co/auth/v1')).toMatchObject({
      origin: 'https://project.supabase.co',
      base: '/auth/v1',
    });
    expect(on('http://127.0.0.1:54999')).toMatchObject({
      origin: 'http://127.0.0.1:54999',
      base: '',
    });
  });
});

describe('the password-set route switch, refused', () => {
  it('stops the server naming the setting, never a value, for any other value or a missing file', () => {
    for (const settings of [
      { [PASSWORD_SET_SETTING]: 'yes' },
      { [PASSWORD_SET_SETTING]: 'on' },
      { [PASSWORD_SET_SETTING]: 'on', [PASSWORD_SET_CREDENTIALS_SETTING]: join(folder, 'none') },
      {
        [PASSWORD_SET_SETTING]: 'on',
        [PASSWORD_SET_CREDENTIALS_SETTING]: credentials,
        GOTRUE_URL: 'http://auth.example.test',
      },
    ]) {
      const read = passwordSetSettings(settings);
      expect(read.kind, JSON.stringify(settings)).toBe('invalid');
      const problem = read.kind === 'invalid' ? read.problem : '';
      expect(problem).toMatch(/PASSWORD_SET|GOTRUE_URL/u);
      expect(problem).not.toContain(MARKER);
      expect(problem).not.toContain(folder);
    }
  });

  it('is refused by the hosted function, which never holds the provider key', () => {
    const KEY_ID = 'test/password-set-switch@1';
    expect(() =>
      createFunctionHandler({
        DELEGATION_CREDENTIAL_KEY_ID: KEY_ID,
        DELEGATION_CREDENTIAL_KEYS: `${KEY_ID}:${randomBytes(32).toString('base64url')}`,
        DATABASE_URL: 'postgres://app:switch@127.0.0.1:1/none',
        GOTRUE_URL: ISSUER,
        SERVED_HOST: 'ops.example.test',
        [PASSWORD_SET_SETTING]: 'on',
      }),
    ).toThrow(/PASSWORD_SET/u);
  });
});

describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'the switch off, on a running API',
  () => {
    let fixture: ApiFixture;
    beforeAll(async () => {
      fixture = await createApiFixture('password_switch');
    }, 180_000);
    afterAll(async () => {
      await fixture?.drop();
    });

    it('serves a signed-in person and does not offer the password-set route', async () => {
      const post = async (api: ReturnType<ApiFixture['compose']>, path: string, body: unknown) =>
        await api.fetch(
          new Request(`http://api.test${path}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              ...authorised(await tokenFor(fixture.member.presented.subject)),
            },
            body: JSON.stringify(body),
          }),
        );
      const off = fixture.compose();
      const board = `${PREFIX.person}${BUSINESS_KEY}/task/board`;
      expect((await post(off, board, { board: null })).status).toBe(200);
      expect((await post(off, PASSWORD_SET_PATH, {})).status).toBe(404);
      // The same request where the route is mounted is read and refused for its body.
      const on = fixture.compose();
      mountPasswordSet(on, fixture.db.app, { businesses: () => Promise.resolve([]) } as never);
      expect((await post(on, PASSWORD_SET_PATH, {})).status).toBe(400);
    });
  },
);
