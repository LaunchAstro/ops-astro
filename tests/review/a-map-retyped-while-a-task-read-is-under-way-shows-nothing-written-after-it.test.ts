// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: #1471: a map retyped while a task read of its ticket is under way, by a reader holding only the map's grant, gives an answer true at one instant or a refusal, never the content written after the retype; a blocker reached through its own map is judged in the same snapshot.
//
// #1471: a reader whose only grant is on a map reads one of its tickets with
// `task.read`, and another connection retypes the map, which ends that reach,
// while the read is under way. The read judges the grant, holds the ticket and
// reads its content in one snapshot, so it answers what was true at that
// instant or refuses; content written with the retype is never in the answer,
// and the next read is refused. The ticket's blockers are judged in the same
// snapshot, each through its own map.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import type { Database } from '../../packages/core-records/src/index.ts';
import { grantTo, type Member } from '../commands/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  codeOf,
  wayfinderWorld,
  type Decider,
  type Made,
  type WayfinderWorld,
} from '../wayfinder/world.ts';

const serverUrl = databaseUrlFromEnvironment();

let w: WayfinderWorld;
let owner: Decider;
beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await wayfinderWorld('oa1471retype', 'oa1471retype');
  owner = await w.decider('Retype owner');
}, 180_000);
afterAll(async () => await w?.drop());

/** The app database, with `before` run ahead of each statement of a snapshot step already begun. */
function watched(
  before: (sql: string, step: number) => Promise<void>,
): Database & { readonly snapshots: () => number } {
  let snapshots = 0;
  return {
    log: w.db.app.log,
    close: async () => {},
    snapshots: () => snapshots,
    withBusiness: async (business, run, options) => {
      if (options?.isolation !== 'repeatable read') {
        return await w.db.app.withBusiness(business, run, options);
      }
      snapshots += 1;
      const step = snapshots;
      return await w.db.app.withBusiness(
        business,
        async (tx) =>
          await run({
            ...tx,
            query: async (sql, params) => {
              await before(sql, step);
              return (await tx.query(sql, params)) as never;
            },
          }),
        options,
      );
    },
  };
}

/** Commits from another connection: `id` is a plain task from now on, and `ticket`, if given, is retitled with it. */
const retype = async (id: string, ticket?: { id: string; title: string }): Promise<void> => {
  await w.db.admin.transaction(async (query) => {
    await query(
      `update public.records set data = jsonb_set(data, '{type}', '"task"')
        where business_id = $1 and id = $2`,
      [w.business, id],
    );
    if (ticket === undefined) return;
    await query(
      `update public.records set data = jsonb_set(data, '{title}', to_jsonb($3::text))
        where business_id = $1 and id = $2`,
      [w.business, ticket.id, ticket.title],
    );
  });
};

const HOLDS_THE_TICKET = 'for share of r';

const mapped = async (title: string): Promise<{ map: Made; ticket: Made }> => {
  const map = await w.create(owner, { title: `Map of ${title}` }, { taskType: 'map' });
  return { map, ticket: await w.create(owner, { title }, { parentId: map.id }) };
};

const readerOf = async (name: string, recordId: string): Promise<Member> =>
  await w.member(name, ['read'], { kind: 'record', id: recordId });

const taskRead = async (reader: Member, recordId: string, database: Database = w.db.app) =>
  await executeRead(database, w.business, reader.presented, { read: 'task.read', recordId });

describe.skipIf(serverUrl === undefined)('a map retyped while its ticket is being read', () => {
  it('with the ticket rewritten beside it, refuses the read and shows none of the new words', async () => {
    const { map, ticket } = await mapped('Rewritten ticket');
    const reader = await readerOf('Retype reader', map.id);
    expect(codeOf(await taskRead(reader, ticket.id))).toBe('applied');
    const after = 'words-written-once-the-map-was-retyped';
    // The map grant has been counted; the ticket is not held yet.
    const database = watched(async (sql, step) => {
      if (step === 1 && sql.includes(HOLDS_THE_TICKET)) {
        await retype(map.id, { id: ticket.id, title: after });
      }
    });
    const answer = await taskRead(reader, ticket.id, database);
    expect({
      code: codeOf(answer),
      leaked: JSON.stringify(answer).includes(after),
      snapshots: database.snapshots(),
    }).toEqual({ code: 'SCOPE_NOT_GRANTED', leaked: false, snapshots: 2 });
  }, 30_000);

  it('once the ticket is held, answers the ticket as the snapshot saw it, and refuses the next read', async () => {
    const { map, ticket } = await mapped('Held ticket');
    const reader = await readerOf('Retype held reader', map.id);
    let held = false;
    let retyped = false;
    const database = watched(async (sql) => {
      if (held && !retyped) {
        retyped = true;
        await retype(map.id);
      }
      held ||= sql.includes(HOLDS_THE_TICKET);
    });
    const answer = await taskRead(reader, ticket.id, database);
    expect(retyped).toBe(true);
    expect({
      code: codeOf(answer),
      title: JSON.stringify(answer).includes('Held ticket'),
      next: codeOf(await taskRead(reader, ticket.id)),
    }).toEqual({ code: 'applied', title: true, next: 'SCOPE_NOT_GRANTED' });
  }, 30_000);
});

describe.skipIf(serverUrl === undefined)('a blocker whose map is retyped during the read', () => {
  it('is named as the snapshot saw it, and in no later read', async () => {
    const blocked = await w.create(owner, { title: 'Blocked task' });
    const { map, ticket: blocker } = await mapped('Blocker on a map');
    await w.db.app.withBusiness(w.business, async (tx) => {
      await tx.query(
        `insert into public.live_record_links (business_id, id, link_type, from_record_id, to_record_id)
         values ($1, $2, 'blocks', $3, $4)`,
        [w.business, randomUUID(), blocker.id, blocked.id],
      );
    });
    const reader = await readerOf('Retype blocker reader', blocked.id);
    await w.db.app.withBusiness(w.business, async (tx) => {
      await grantTo(tx, reader, 'read', { kind: 'record', id: map.id });
    });
    const blockersIn = async (database: Database = w.db.app): Promise<unknown> => {
      const answer = await executeRead(database, w.business, reader.presented, {
        read: 'task.read',
        recordId: blocked.id,
        detail: 'full',
      });
      expect(codeOf(answer)).toBe('applied');
      return (answer as { readonly view?: { readonly blockedBy?: unknown } }).view?.blockedBy;
    };
    let retyped = false;
    const database = watched(async (sql) => {
      if (retyped || !sql.includes("l.link_type = 'blocks'")) return;
      retyped = true;
      await retype(map.id);
    });
    expect(await blockersIn(database)).toStrictEqual([blocker.id]);
    expect(retyped).toBe(true);
    expect(await blockersIn()).toStrictEqual([]);
  }, 30_000);
});
