// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: malformed live settings stop start-up without telling their value; without the key the route is 404; the key and token reach no log or refusal
//
// #1277 PR 2: the two live settings. A malformed one stops the function from
// starting, naming the setting and never its value; with no signing key the
// mint route is a bare 404 (self-hosted, rollback), so a page stays on the
// floor; the signing key and a minted token never appear in a log line, an
// error or a refused answer; a minted token joins no carriage topic.
//
// Feature reds: on main the settings are ignored and the route is absent.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TEST_ONLY_MARKER } from '../support/marker.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { authorised, tokenFor } from './fixture.ts';
import { createTokenWorld, handlerOf, mint, type TokenWorld } from './live-token-world.ts';

let world: TokenWorld;

const startUp = (over: Record<string, string>): string => {
  try {
    handlerOf(world.settings(over));
    return '';
  } catch (cause) {
    return cause instanceof Error ? cause.message : String(cause);
  }
};

// eslint-disable-next-line max-lines-per-function -- one suite over one world
describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'the live Realtime settings',
  { timeout: 120_000 },
  // eslint-disable-next-line max-lines-per-function -- one suite over one world
  () => {
    beforeAll(async () => {
      world = await createTokenWorld('live_token_settings');
    }, 240_000);

    afterAll(async () => {
      await world?.drop();
    });

    it.each([
      [
        'LIVE_REALTIME_SIGNING_KEY',
        { LIVE_REALTIME_SIGNING_KEY: `{"kty":"EC","d":"${TEST_ONLY_MARKER}"}` },
      ],
      ['LIVE_REALTIME_SIGNING_KEY', { LIVE_REALTIME_SIGNING_KEY: TEST_ONLY_MARKER }],
      ['LIVE_REALTIME_KEY_ID', { LIVE_REALTIME_KEY_ID: `bad id ${TEST_ONLY_MARKER}` }],
      ['LIVE_REALTIME_KEY_ID', { LIVE_REALTIME_KEY_ID: '' }],
      ['SUPABASE_REALTIME_URL', { SUPABASE_REALTIME_URL: `http://${TEST_ONLY_MARKER}` }],
      ['SUPABASE_REALTIME_URL', { SUPABASE_REALTIME_URL: 'wss://example.test:abc/realtime/v1' }],
      ['SUPABASE_REALTIME_URL', { SUPABASE_REALTIME_URL: 'wss://user@example.test/realtime/v1' }],
      ['SUPABASE_REALTIME_URL', { SUPABASE_REALTIME_URL: 'wss://example.test/realtime/v1?x=1' }],
      ['SUPABASE_REALTIME_URL', { SUPABASE_REALTIME_URL: 'wss://example.test/realtime/v1?' }],
      ['SUPABASE_REALTIME_URL', { SUPABASE_REALTIME_URL: 'wss://example.test/realtime/v1#' }],
      ['SUPABASE_PUBLISHABLE_KEY', { SUPABASE_PUBLISHABLE_KEY: '' }],
    ])('a malformed or missing %s stops start-up, named, its value never told', (name, over) => {
      const problem = startUp(over);
      expect(problem).toContain(name);
      expect(problem).not.toContain(TEST_ONLY_MARKER);
      expect(problem).not.toContain(world.key.d);
    });

    it('a signing key whose own kid is not LIVE_REALTIME_KEY_ID stops start-up', () => {
      const other = JSON.stringify({ ...JSON.parse(world.key.setting), kid: 'another-key' });
      expect(startUp({ LIVE_REALTIME_SIGNING_KEY: other })).toContain('LIVE_REALTIME_KEY_ID');
    });

    it('with no signing key the route is a bare 404, the key id alone or neither set', async () => {
      for (const over of [
        { LIVE_REALTIME_SIGNING_KEY: '' },
        { LIVE_REALTIME_SIGNING_KEY: '', LIVE_REALTIME_KEY_ID: '' },
      ]) {
        const handle = handlerOf(world.settings(over));
        const member = authorised(await tokenFor(world.member.presented.subject)); // oxlint-disable-line no-await-in-loop -- one deployment at a time
        const answer = await mint(handle, member, ['board']); // oxlint-disable-line no-await-in-loop -- one deployment at a time
        expect(answer.status).toBe(404);
        expect(answer.body).not.toHaveProperty('token');
      }
    });

    it('the key and a minted token never reach a log line, an error or a refused answer', async () => {
      const said: string[] = [];
      const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
        vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => {
          said.push(parts.map(String).join(' '));
        }),
      );
      try {
        const handle = handlerOf(world.settings());
        const member = authorised(await tokenFor(world.member.presented.subject));
        const minted = await mint(handle, member, ['board']);
        const token = String(minted.body['token']);
        expect(token.split('.')).toHaveLength(3);
        const refused = [
          await mint(handle, member, ['nothing-real']),
          await mint(handle, authorised(await tokenFor(world.bea.presented.subject)), ['board']),
          await mint(handle, {}, ['board']),
          await mint(handle, authorised(token), ['board']),
        ];
        for (const answer of refused) {
          expect(answer.text).not.toContain(world.key.d);
          expect(answer.text).not.toContain(token);
        }
        expect(minted.text).not.toContain(world.key.d);
        for (const line of said) {
          expect(line).not.toContain(world.key.d);
          expect(line).not.toContain(token);
        }
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    });

    it('a minted token joins no carriage topic', async () => {
      const handle = handlerOf(world.settings());
      const minted = await mint(
        handle,
        authorised(await tokenFor(world.member.presented.subject)),
        ['board'],
      );
      const claims = String(minted.body['token']).split('.')[1] ?? '';
      const decoded = Buffer.from(claims, 'base64url').toString('utf8');
      const [row] = await world.fixture.db.admin.transaction(async (execute) => {
        await execute(`select set_config('request.jwt.claims', $1, true)`, [decoded]);
        return await execute<{ joins: boolean }>(`select public.ops_carry_may_join($1) as joins`, [
          `carry:${world.alpha}:call:${world.tasks[0]}`,
        ]);
      });
      expect(row?.joins).toBe(false);
    });
  },
);
