// SPDX-License-Identifier: AGPL-3.0-only
//
// The hosted preset (`--env production`) keeps its credentials in its own
// files, apart from the plain files a hand-set origin uses, so a bearer signed
// in for one origin is never sent to the other. The origins and their sign-in
// services are a stand-in fetch.

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HAND_SET, ISSUER, KEY, PRODUCTION, run, standIn, type Seen } from './preset-stand-in.ts';

let folder: string;
let seen: Seen[];
let env: Record<string, string>;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'cli-presets-'));
  const stand = standIn();
  seen = stand.seen;
  vi.stubGlobal('fetch', stand.fetch);
  env = {
    OPS_ASTRO_TOKEN_FILE: join(folder, 'token'),
    OPS_ASTRO_DELEGATION_FILE: join(folder, 'delegation'),
    OPS_ASTRO_PASSWORD: 'preset-password-canary',
    OPS_ASTRO_BUSINESS: 'alpha',
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(folder, { recursive: true, force: true });
});

const bearerOf = (one: Seen): string | undefined => one.headers['authorization'];

/** A login by hand: the hand-set origin's issuer and key, saved to the plain file. */
const handLogin = async (email: string) =>
  await run(['login', '--gotrue', ISSUER[HAND_SET] ?? '', '--email', email], {
    ...env,
    SUPABASE_PUBLISHABLE_KEY: KEY[HAND_SET] ?? '',
  });

// eslint-disable-next-line max-lines-per-function -- one journey across both origins, read top to bottom
describe('the hosted preset keeps its own credentials', () => {
  it('a hand-set login is sent only to its origin, and production uses its own', async () => {
    const hand = await handLogin('ada@example.test');
    expect(hand.code, hand.err).toBe(0);
    const handToken = readFileSync(join(folder, 'token'), 'utf8').trim();
    expect(existsSync(join(folder, 'token.production'))).toBe(false);

    seen.length = 0;
    const listed = await run(['task.board', '--api', HAND_SET, '--json', '{"board":null}'], env);
    expect(listed.code, listed.err).toBe(0);
    expect(seen.map((one) => new URL(one.url).origin)).toStrictEqual([HAND_SET]);
    expect(bearerOf(seen[0] as Seen)).toBe(`Bearer ${handToken}`);

    seen.length = 0;
    const unsigned = await run(
      ['task.board', '--env', 'production', '--json', '{"board":null}'],
      env,
    );
    expect(unsigned.code).toBe(2);
    expect(seen).toStrictEqual([]);

    const production = await run(
      ['login', '--env', 'production', '--email', 'ada@example.test'],
      env,
    );
    expect(production.code, production.err).toBe(0);
    const productionToken = readFileSync(join(folder, 'token.production'), 'utf8').trim();
    expect(productionToken).not.toBe(handToken);
    expect(readFileSync(join(folder, 'token'), 'utf8').trim()).toBe(handToken);

    seen.length = 0;
    const operation = await run(['person.list', '--env', 'production'], env);
    expect(operation.code, operation.err).toBe(0);
    expect(seen.map((one) => new URL(one.url).origin)).toStrictEqual([PRODUCTION]);
    expect(bearerOf(seen[0] as Seen)).toBe(`Bearer ${productionToken}`);
  });

  it('logout under the preset leaves the hand-set login signed in', async () => {
    const hand = await handLogin('ada@example.test');
    const production = await run(
      ['login', '--env', 'production', '--email', 'a@example.test'],
      env,
    );
    expect([hand.code, production.code]).toStrictEqual([0, 0]);
    expect((await run(['logout', '--env', 'production'], env)).code).toBe(0);
    expect(existsSync(join(folder, 'token.production'))).toBe(false);
    expect(existsSync(join(folder, 'token'))).toBe(true);
  });

  it('OPS_ASTRO_ENV picks the preset as --env does', async () => {
    const preset = { ...env, OPS_ASTRO_ENV: 'production' };
    expect((await run(['login', '--email', 'ada@example.test'], preset)).code).toBe(0);
    seen.length = 0;
    expect((await run(['task.board', '--json', '{"board":null}'], preset)).code).toBe(0);
    expect(seen.map((one) => new URL(one.url).origin)).toStrictEqual([PRODUCTION]);
  });

  it('a visual operation under a preset links to that preset’s app', async () => {
    const handed = await run(
      ['review.view', '--env', 'production', '--json', '{"key":"T-7"}'],
      env,
    );
    expect(handed.code, handed.err).toBe(0);
    expect(JSON.parse(handed.out)).toMatchObject({ handoff: `${PRODUCTION}/task/T-7` });
  });
});
