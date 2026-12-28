// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: a deployment with the live stream and no Realtime mint closes each read-domain topic alone and keeps every other topic joined, and with the mint mounted a domain still hands the whole join to Realtime with a bare 404
//
// PR #3203 review: the tab's one stream (C4) carries no read-domain topic
// (`clients`, `client:<id>`, `questionnaire:<id>`, ...). A hosted deployment
// answers a join naming one with a bare 404, which hands the tab to the
// Realtime mint that does carry them. A deployment with the SSE stream and no
// mint has nowhere to hand it, so the stream closes each domain alone (its page
// keeps its own floor) and keeps every other topic it was asked for.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import {
  connect,
  connectListener,
  type Database,
  type Listener,
} from '../../packages/core-records/src/index.ts';
import { admitReads, executeRead } from '../../packages/core-commands/src/index.ts';
import { runtimeKeys } from '../../packages/core-runtime/src/index.ts';
import { composeApi } from '../../apps/api/server.ts';
import type { LiveMinting } from '../../apps/api/live-realtime-settings.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { testSignIn } from '../support/sign-in.ts';
import { startLiveTopics, type LiveTopics } from '../../apps/api/live.ts';
import { ISSUER, tokenFor } from './fixture.ts';
import { carriesOnly, count, join, within, type Joined } from './c4-live-support.ts';
import { openSchedules, type Schedules } from '../runtime/schedules-harness.ts';

const serverUrl = databaseUrlFromEnvironment();

let s: Schedules;
let key: string;
let pool: Database;
let listener: Listener;
let topics: LiveTopics;
const opened: Joined[] = [];

/** Never signs here: the hosted case only needs the mint route mounted. */
const MINTING = {
  key: { kty: 'EC', kid: 'unused-key-id', alg: 'ES256' },
  url: 'wss://realtime.invalid/realtime/v1',
  apiKey: 'unused',
} as const satisfies LiveMinting;

const apiWith = (minting?: LiveMinting): Hono =>
  composeApi({
    database: pool,
    admin: s.db.admin,
    signIn: testSignIn(ISSUER),
    keys: runtimeKeys({ ...process.env }),
    executeRead,
    live: { topics, recheckMs: 200, admit: admitReads },
    ...(minting === undefined ? {} : { liveRealtime: { minting } }),
  }).app;

const open = async (api: Hono, names: readonly string[]): Promise<Joined> => {
  const joined = await join(api, key, names, await tokenFor(s.decider.presented.subject));
  opened.push(joined);
  return joined;
};

describe.skipIf(serverUrl === undefined)(
  'an SSE-only deployment closes read domains and keeps the rest',
  { timeout: 30_000 },
  () => {
    beforeAll(async () => {
      s = await openSchedules('ssedom', 1_000_000);
      const rows = await s.db.admin.execute<{ key: string }>(
        'select key from public.businesses where id = $1',
        [s.business],
      );
      key = String(rows[0]?.key);
      pool = connect(s.db.appUrl, { max: 4 });
      listener = connectListener(s.db.appUrl);
      topics = await startLiveTopics(listener);
    }, 180_000);

    afterAll(async () => {
      await Promise.allSettled(opened.map(async (joined) => await joined.stop()));
      await topics?.close();
      await pool?.close();
      await s?.db.drop();
    });

    it('without a mint, a domain beside the board is closed alone and the board stays joined', async () => {
      const named = ['board', 'clients'];
      const tab = await open(apiWith(), named);
      expect(tab.status, JSON.stringify(tab.refusal)).toBe(200);
      await within(2_000, () => count(tab, 'closed', 'clients') === 1, 'clients closed');
      await within(2_000, () => count(tab, 'resync', 'board') === 1, 'board joined');
      expect(count(tab, 'closed', 'board')).toBe(0);
      expect(tab.ended).toBe(false);
      carriesOnly(tab, named);
    });

    it('without a mint, a join naming only domains closes each of them instead of a 404', async () => {
      const named = ['clients', `client:${randomUUID()}`, `questionnaire:${randomUUID()}`];
      const tab = await open(apiWith(), named);
      expect(tab.status, JSON.stringify(tab.refusal)).toBe(200);
      await within(2_000, () => tab.ended, 'nothing left to follow, the stream ended');
      for (const each of named) expect(count(tab, 'closed', each), each).toBe(1);
      carriesOnly(tab, named);
    });

    it('with the mint mounted, a domain still hands the whole join to Realtime with a bare 404', async () => {
      const tab = await open(apiWith(MINTING), ['board', 'clients']);
      expect([tab.status, tab.raw]).toEqual([404, '']);
    });
  },
);
