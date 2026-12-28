// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: the live receive policy admits only a token this API minted for the topic's business listing the topic; sign-in, other-business and carriage tokens hear nothing
//
// #1277 PR 1: a token the API minted for one business and its listed topics
// is the only thing the receive policy lets hear a `live:` topic. Where
// Realtime is absent, or a broadcast fails to store, nothing else changes.
//
// Feature reds (main has no `live:` policy): the cases where a page hears its
// own topic. Regression guards (pass on main): every refusal, and the last block.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { createRealtimeDatabase, type RealtimeDatabase } from '../support/realtime-database.ts';
import { asIssued, realtimeHub, type RealtimeHub } from '../support/realtime-hub.ts';
import {
  clearSignals,
  liveWorld,
  mayReceive,
  minted,
  signals,
  topicOf,
  type LiveWorld,
} from './live-publish-world.ts';

const serverUrl = databaseUrlFromEnvironment();

let hosted: RealtimeDatabase;
let alpha: LiveWorld;
let beta: LiveWorld;

const write = async (world: LiveWorld, sql: string, params: readonly unknown[]): Promise<void> => {
  await hosted.app.withBusiness(world.id, async (tx) => {
    await tx.query(sql, [...params]);
  });
};

const retitle = (task: string, title: string) =>
  `update public.records set data = jsonb_set(data, '{title}', to_jsonb('${title}'::text)) where id = '${task}'`;

// eslint-disable-next-line max-lines-per-function -- one suite over shared databases
describe.skipIf(serverUrl === undefined)(
  'hosted live signals: who may hear',
  { timeout: 60_000 },
  // eslint-disable-next-line max-lines-per-function -- one suite over shared databases
  () => {
    beforeAll(async () => {
      hosted = await createRealtimeDatabase('live_publish_hear');
      alpha = await liveWorld(hosted.app, 'alpha');
      beta = await liveWorld(hosted.app, 'beta');
    }, 240_000);

    afterAll(async () => {
      await hosted?.drop();
    });

    beforeEach(async () => {
      await clearSignals(hosted.admin);
    });

    // eslint-disable-next-line max-lines-per-function -- one suite over shared databases
    describe('who may hear', () => {
      const board = () => topicOf(alpha.id, 'board');
      const party = (n: 0 | 1) => topicOf(alpha.id, 'party', alpha.clients[n]);

      it("a token for B hears none of A's topics, even one listing them", async () => {
        const listing = [board(), party(0)];
        for (const topic of listing) {
          // oxlint-disable-next-line no-await-in-loop -- one transaction's statements, in order
          expect(await mayReceive(hosted.admin, topic, minted(beta.id, listing))).toBe(false);
        }
        expect(
          await mayReceive(
            hosted.admin,
            topicOf(beta.id, 'board'),
            minted(beta.id, [topicOf(beta.id, 'board')]),
          ),
        ).toBe(true);
      });

      it("a client 1 token hears client 1's topic only: not client 2's, the board or an unlisted task", async () => {
        const claims = minted(alpha.id, [party(0)]);
        expect(await mayReceive(hosted.admin, party(0), claims)).toBe(true);
        expect(await mayReceive(hosted.admin, party(1), claims)).toBe(false);
        expect(await mayReceive(hosted.admin, board(), claims)).toBe(false);
        expect(
          await mayReceive(hosted.admin, topicOf(alpha.id, 'task', alpha.tasks[1]), claims),
        ).toBe(false);
      });

      it.each([
        ['another issuer', { iss: 'https://example.invalid/auth/v1' }],
        ['another audience', { aud: 'authenticated' }],
        ['an expired token', { exp: Math.floor(Date.now() / 1000) - 1 }],
        ['no topic list', { ops_live: { b: 'x' } }],
      ])('%s hears nothing', async (_name, over) => {
        expect(await mayReceive(hosted.admin, board(), minted(alpha.id, [board()], over))).toBe(
          false,
        );
      });

      it('a sign-in token, as the provider issues it, hears no live topic', async () => {
        const claims = asIssued({ sub: randomUUID(), role: 'authenticated', aud: 'authenticated' });
        expect(await mayReceive(hosted.admin, board(), claims)).toBe(false);
      });

      it('a minted token hears no carriage topic', async () => {
        const call = `carry:${alpha.id}:call:${randomUUID()}`;
        expect(await mayReceive(hosted.admin, call, minted(alpha.id, [call]))).toBe(false);
      });

      it('through the hub: a joined A page hears its change, a joined B page hears none of it', async () => {
        const hub: RealtimeHub = await realtimeHub(hosted.adminUrl);
        try {
          const a = await hub.join(board(), minted(alpha.id, [board()]), { asGiven: true });
          const b = await hub.join(
            topicOf(beta.id, 'board'),
            minted(beta.id, [topicOf(beta.id, 'board')]),
            {
              asGiven: true,
            },
          );
          if (a === 'refused' || b === 'refused')
            throw new Error('a page was refused its own board');
          await write(alpha, retitle(alpha.tasks[0], 'heard'), []);
          await expect.poll(() => a.heard.length, { timeout: 5_000 }).toBe(1);
          expect(a.heard[0]?.event).toBe('changed');
          expect(b.heard).toStrictEqual([]);
        } finally {
          await hub.close();
        }
      });
    });

    // eslint-disable-next-line max-lines-per-function -- one suite over shared databases
    describe('regression guards', () => {
      it('a rolled-back savepoint and a rolled-back transaction send nothing', async () => {
        await hosted.app.withBusiness(alpha.id, async (tx) => {
          await tx.query('savepoint before_change');
          await tx.query(retitle(alpha.tasks[1], 'undone'));
          await tx.query('rollback to savepoint before_change');
        });
        await hosted.app
          .withBusiness(alpha.id, async (tx) => {
            await tx.query(retitle(alpha.tasks[1], 'undone'));
            throw new Error('roll back');
          })
          .catch(() => {});
        expect(await signals(hosted.admin)).toStrictEqual([]);
      });

      it('a broadcast that fails to store never fails the write', async () => {
        await hosted.admin.execute(
          `alter table realtime.messages add constraint refuse_live check (topic not like 'live:%') not valid`,
        );
        try {
          await write(alpha, retitle(alpha.tasks[1], 'kept'), []);
          const [row] = await hosted.admin.execute<{ title: string }>(
            `select data ->> 'title' as title from public.records where id = $1`,
            [alpha.tasks[1]],
          );
          expect(row?.title).toBe('kept');
        } finally {
          await hosted.admin.execute('alter table realtime.messages drop constraint refuse_live');
        }
      });

      it('where Realtime is absent the migrations apply and a task write works', async () => {
        const plain: FreshDatabase = await createFreshDatabase({ part: 'live_publish_plain' });
        try {
          const world = await liveWorld(plain.app, 'gamma');
          await plain.app.withBusiness(world.id, async (tx) => {
            await tx.query(retitle(world.tasks[0], 'plain'));
          });
          const [schema] = await plain.admin.execute<{ found: boolean }>(
            `select to_regnamespace('realtime') is not null as found`,
          );
          expect(schema?.found).toBe(false);
        } finally {
          await plain.drop();
        }
      }, 240_000);
    });
  },
);
