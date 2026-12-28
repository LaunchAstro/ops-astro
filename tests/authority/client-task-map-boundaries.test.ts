// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Client task read grants never reach off-client tickets or their identifiers through map views, frontier, blocker links or inbox fallback.
import { afterAll, beforeAll, expect, it as vitestIt } from 'vitest';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { taskAccess } from '../../packages/core-records/src/inbox/access.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { enrol, grantTo } from '../commands/fixture.ts';
import { outcomeOf } from '../commands/time-world.ts';
import {
  clientTask,
  clientTaskWorld,
  scopedMember,
  type ClientTaskWorld,
} from './client-task-scope-world.ts';

const serverUrl = databaseUrlFromEnvironment();
const it = serverUrl === undefined ? vitestIt.skip : vitestIt;
let w: ClientTaskWorld;
beforeAll(async () => {
  if (serverUrl !== undefined) w = await clientTaskWorld('clientmapboundaries');
}, 180_000);
afterAll(async () => await w?.db.drop());

it('a party grant on a map never reaches a planted off-client ticket through that map', async () => {
  const { member } = await scopedMember(w);
  const { map, ticket } = await crossedClientMap();
  expect(
    await w.db.app.withBusiness(
      w.alpha,
      async (tx) => await taskAccess(tx, member.personId, ticket),
    ),
  ).toBe('withheld');
  const target = await clientTask(w, w.other);
  await w.db.admin.execute(
    "update public.records set data = jsonb_set(data, '{parent}', to_jsonb($2::text)) where id = $1",
    [target, map],
  );
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, member, 'read', { kind: 'record', id: target });
    await grantTo(tx, member, 'write', { kind: 'record', id: target });
  });
  const [targetRow] = await w.db.admin.execute<{ readonly revision: number }>(
    'select revision from records where id = $1',
    [target],
  );
  expect(
    outcomeOf(
      await w.as(w.alpha, member, {
        command: 'task.set_blocking',
        recordId: target,
        expectedRevision: Number(targetRow?.revision),
        blockedBy: [ticket],
      }),
    ),
  ).toEqual({ code: 'NOT_FOUND', names: ['blockedBy'] });
  const read = await executeRead(w.db.app, w.alpha, member.presented, {
    read: 'task.read',
    recordId: ticket,
  });
  expect(isCommandRefusal(read)).toBe(true);
  expect(outcomeOf(await w.as(w.alpha, member, { command: 'time.start', taskId: ticket }))).toEqual(
    { code: 'NOT_FOUND', names: [] },
  );
  const board = await executeRead(w.db.app, w.alpha, member.presented, {
    read: 'task.board',
    board: null,
  });
  expect(JSON.stringify(board)).not.toContain(ticket);
});

async function crossedClientMap(): Promise<{ readonly map: string; readonly ticket: string }> {
  const map = await clientTask(w, w.client);
  const ticket = await clientTask(w, w.other);
  await w.db.admin.execute(
    "update public.records set data = data || jsonb_build_object('type', 'map') where id = $1",
    [map],
  );
  await w.db.admin.execute(
    "update public.records set data = jsonb_set(data, '{parent}', to_jsonb($2::text)) where id = $1",
    [ticket, map],
  );
  const [placed] = await w.db.admin.execute<{ readonly uuid_4: string }>(
    'select uuid_4 from records where id = $1',
    [ticket],
  );
  expect(placed?.uuid_4).toBe(map);
  return { map, ticket };
}

it.each(['map.view', 'map.frontier'] as const)(
  '%s withholds off-client tickets while an exact map grant still reads them',
  async (read) => {
    const { member } = await scopedMember(w);
    const { map, ticket } = await crossedClientMap();
    const own = await clientTask(w, w.client);
    await w.db.admin.execute(
      "update records set data = jsonb_set(data, '{parent}', to_jsonb($2::text)) where id = $1",
      [own, map],
    );
    await plantMapReadModels(map, ticket, own);
    const answer = await executeRead(w.db.app, w.alpha, member.presented, { read, recordId: map });
    expect(isCommandRefusal(answer)).toBe(false);
    expect(JSON.stringify(answer)).toContain(own);
    expect(JSON.stringify(answer)).not.toContain(ticket);
    if (read === 'map.view')
      expect(answer).toMatchObject({ map: { outOfScope: [{ ticketId: null }] } });
    const exact = await enrol(w.db.app, w.alpha, 'exact map reader');
    await w.db.app.withBusiness(
      w.alpha,
      async (tx) => await grantTo(tx, exact, 'read', { kind: 'record', id: map }),
    );
    const control = await executeRead(w.db.app, w.alpha, exact.presented, { read, recordId: map });
    expect(isCommandRefusal(control)).toBe(false);
    expect(JSON.stringify(control)).toContain(ticket);
    if (read === 'map.view')
      expect(control).toMatchObject({ map: { outOfScope: [{ ticketId: ticket }] } });
  },
);

async function plantMapReadModels(map: string, ticket: string, own: string): Promise<void> {
  await w.db.admin.execute(
    `insert into map_summaries (business_id, id, map_id, version, open_tickets, closed_tickets, fog, out_of_scope)
     values ($1, gen_random_uuid(), $2, 1, 2, 0, 0, 1)
     on conflict (business_id, map_id) do update set version = 1`,
    [w.alpha, map],
  );
  await w.db.admin.execute(
    `insert into map_components (business_id, id, map_id, kind, body, ticket_id, position, created_version)
     values ($1, gen_random_uuid(), $2, 'out_of_scope', 'Scope note', $3, 1, 1)`,
    [w.alpha, map, ticket],
  );
  await w.db.app.withBusiness(
    w.alpha,
    async (tx) =>
      await tx.query(
        `insert into live_record_links (business_id, id, link_type, from_record_id, to_record_id)
     values ($1, gen_random_uuid(), 'blocks', $2, $3)`,
        [w.alpha, ticket, own],
      ),
  );
  await w.db.admin.execute(
    `insert into map_frontier (business_id, id, map_id, ticket_id, position)
     values ($1, gen_random_uuid(), $2, $3, 1), ($1, gen_random_uuid(), $2, $4, 2)
     on conflict (business_id, map_id, ticket_id) do update set position = excluded.position`,
    [w.alpha, map, ticket, own],
  );
  await w.db.admin.execute('update map_summaries set version = 1 where map_id = $1', [map]);
}

it('a client-readable task withholds an off-client blocker reached only through its map', async () => {
  const { member } = await scopedMember(w);
  const { map, ticket } = await crossedClientMap();
  const own = await clientTask(w, w.client);
  await w.db.admin.execute(
    "update records set data = jsonb_set(data, '{parent}', to_jsonb($2::text)) where id = $1",
    [own, map],
  );
  await plantMapReadModels(map, ticket, own);
  const read = await executeRead(w.db.app, w.alpha, member.presented, {
    read: 'task.read',
    recordId: own,
    detail: 'full',
  });
  expect(isCommandRefusal(read)).toBe(false);
  expect(JSON.stringify(read)).not.toContain(ticket);
});
