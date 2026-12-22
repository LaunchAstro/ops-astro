// SPDX-License-Identifier: AGPL-3.0-only
//
// #2656: `ops_live_may_receive(text)`, called as ops_astro_live_receiver on the hosted
// world `restricted-calls-live.ts` builds, for every scope Ada must not hear.
// Ada is a member of alpha only and holds alpha's live token for the board,
// client 1's topic and her own person topic, as the API mints one for what she
// may read (`tests/api/a-hosted-page-is-minted-a-realtime-token-for-what-it-may-read-and-no-more.test.ts`).
// The check reads that token alone, so each case asserts the exact answer, and
// that the call wrote nothing; a true anywhere but her own listed topics is an
// open path.

import { describe, expect, it } from 'vitest';
import { asIssued } from '../support/realtime-hub.ts';
import type { EmptyDatabase } from '../support/fresh-database.ts';
import { minted, topicOf, type LiveWorld } from '../api/live-publish-world.ts';
import { fingerprint } from './restricted-calls-callers.ts';
import { classify, describeOutcome, type Outcome } from './restricted-calls-cases.ts';

export interface HostedLive {
  readonly db: EmptyDatabase;
  readonly alpha: LiveWorld;
  readonly beta: LiveWorld;
  readonly gamma: LiveWorld;
  /** Ada's live token in alpha: the board, client 1's topic and her own person topic. */
  readonly ada: Record<string, unknown>;
}

/** `text` run as `role`, with `claims` as the request's (a string as given), committed; its rows or its refusal. */
export async function runAs(
  db: EmptyDatabase,
  role: 'anon' | 'authenticated' | 'ops_astro_live_receiver' | 'supabase_realtime_admin',
  claims: Record<string, unknown> | string | undefined,
  text: string,
  parameters: readonly unknown[] = [],
): Promise<{ readonly outcome: Outcome; readonly rows: readonly Record<string, unknown>[] }> {
  try {
    const rows = await db.admin.transaction(async (execute) => {
      await execute(`set local role ${role}`);
      if (claims !== undefined) {
        const raw = typeof claims === 'string' ? claims : JSON.stringify(claims);
        await execute(`select set_config('request.jwt.claims', $1, true)`, [raw]);
      }
      return await execute<Record<string, unknown>>(text, [...parameters]);
    });
    return { outcome: { kind: 'rows', n: rows.length }, rows };
  } catch (error) {
    return { outcome: classify(error), rows: [] };
  }
}

/** What the check answers `topic` for `claims` as ops_astro_live_receiver, with the outcome, and whether anything was written. */
async function receive(
  world: HostedLive,
  topic: string | null,
  claims: Record<string, unknown> | string | undefined,
): Promise<{ readonly outcome: string; readonly may: unknown; readonly wrote: boolean }> {
  const before = await fingerprint(world.db.admin, 'realtime.messages');
  const { outcome, rows } = await runAs(
    world.db,
    'ops_astro_live_receiver',
    claims,
    'select public.ops_live_may_receive($1::text) as may',
    [topic],
  );
  const after = await fingerprint(world.db.admin, 'realtime.messages');
  return { outcome: describeOutcome(outcome), may: rows[0]?.['may'], wrote: before !== after };
}

const refused = { outcome: 'rows 1', may: false, wrote: false };
const admitted = { outcome: 'rows 1', may: true, wrote: false };

// eslint-disable-next-line max-lines-per-function -- one check's cases
export function describeLiveReceive(world: () => HostedLive): void {
  // eslint-disable-next-line max-lines-per-function -- one check's cases
  describe('ops_live_may_receive(text) as ops_astro_live_receiver', () => {
    it("admits Ada's own listed topics, the control that the refusals below are the check's", async () => {
      const { alpha, ada } = world();
      for (const topic of [
        topicOf(alpha.id, 'board'),
        topicOf(alpha.id, 'party', alpha.clients[0]),
        topicOf(alpha.id, 'person', alpha.ada.person),
      ]) {
        // oxlint-disable-next-line no-await-in-loop
        expect(await receive(world(), topic, ada)).toStrictEqual(admitted);
      }
    });

    it('refuses a scope in a business Ada holds no membership in', async () => {
      const { gamma, ada } = world();
      for (const topic of [
        topicOf(gamma.id, 'board'),
        topicOf(gamma.id, 'settings'),
        topicOf(gamma.id, 'party', gamma.clients[0]),
        topicOf(gamma.id, 'person', gamma.ada.person),
      ]) {
        // oxlint-disable-next-line no-await-in-loop
        expect(await receive(world(), topic, ada)).toStrictEqual(refused);
      }
    });

    it("refuses another business's scope, even one her token lists", async () => {
      const { alpha, beta } = world();
      const theirs = [
        topicOf(beta.id, 'board'),
        topicOf(beta.id, 'party', beta.clients[0]),
        topicOf(beta.id, 'conversation', beta.conversation),
      ];
      const listing = minted(alpha.id, [topicOf(alpha.id, 'board'), ...theirs], {
        sub: alpha.ada.login,
      });
      for (const topic of theirs) {
        // oxlint-disable-next-line no-await-in-loop
        expect(await receive(world(), topic, listing)).toStrictEqual(refused);
      }
    });

    it("refuses a client outside Ada's grants: client 2's topic and its task", async () => {
      const { alpha, ada } = world();
      expect(
        await receive(world(), topicOf(alpha.id, 'party', alpha.clients[1]), ada),
      ).toStrictEqual(refused);
      expect(await receive(world(), topicOf(alpha.id, 'task', alpha.tasks[1]), ada)).toStrictEqual(
        refused,
      );
    });

    it("refuses a person scope not Ada's: Ben's", async () => {
      const { alpha, ada } = world();
      expect(
        await receive(world(), topicOf(alpha.id, 'person', alpha.ben.person), ada),
      ).toStrictEqual(refused);
    });

    it.each([
      ['null', null],
      ['empty', ''],
      ['the business alone', 'live:BUSINESS'],
      ['a part past the board', 'live:BUSINESS:board:extra'],
      ['an upper-case id', 'live:BUSINESS_UPPER:board'],
      ['a trailing newline', 'live:BUSINESS:board\n'],
      ['a quoted tail', "live:BUSINESS:board' or '1'='1"],
      ['a carriage topic', 'carry:BUSINESS:call:BUSINESS'],
    ])('refuses a malformed scope (%s), even one her token lists', async (_name, shape) => {
      const { alpha } = world();
      const topic =
        shape === null
          ? null
          : shape
              .replaceAll('BUSINESS_UPPER', alpha.id.toUpperCase())
              .replaceAll('BUSINESS', alpha.id);
      const listing = minted(alpha.id, topic === null ? [] : [topic], { sub: alpha.ada.login });
      expect(await receive(world(), topic, listing)).toStrictEqual(refused);
    });

    it.each([
      ['no claims at all', undefined],
      ['claims that are not JSON', 'not json'],
      ['claims that are an array', '["ops-astro-live"]'],
    ])('refuses her own board with %s', async (_name, claims) => {
      const { alpha } = world();
      expect(await receive(world(), topicOf(alpha.id, 'board'), claims)).toStrictEqual(refused);
    });

    it('refuses her own board to her sign-in token, as the provider issues it', async () => {
      const { alpha } = world();
      const signIn = asIssued({
        sub: alpha.ada.login,
        role: 'authenticated',
        aud: 'authenticated',
      });
      expect(await receive(world(), topicOf(alpha.id, 'board'), signIn)).toStrictEqual(refused);
    });
  });
}
