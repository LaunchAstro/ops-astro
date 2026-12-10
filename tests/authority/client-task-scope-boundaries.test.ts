// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it as vitestIt } from 'vitest';
import { issueGrant } from '../../packages/core-records/src/authority/grants.ts';
import {
  readableRecordIds,
  readableScope,
} from '../../packages/core-records/src/authority/readable-scope.ts';
import { coveredScopes } from '../../packages/core-records/src/authority/covered-scopes.ts';
import { taskAccess } from '../../packages/core-records/src/inbox/access.ts';
import { changesSince } from '../../packages/core-records/src/tasks/changes.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { enrol, grantTo } from '../commands/fixture.ts';
import { outcomeOf } from '../commands/time-world.ts';
import {
  clientTask,
  clientTaskWorld,
  personSubjects,
  reaches,
  scopedMember,
  type ClientTaskWorld,
} from './client-task-scope-world.ts';

const serverUrl = databaseUrlFromEnvironment();
const it = serverUrl === undefined ? vitestIt.skip : vitestIt;
let w: ClientTaskWorld;
beforeAll(async () => {
  if (serverUrl !== undefined) w = await clientTaskWorld('clientboundaries');
}, 180_000);
afterAll(async () => await w?.db.drop());

it('a staff actor grant reaches its client only while its actor and membership are active', async () => {
  const member = await enrol(w.db.app, w.alpha, 'actor client reader');
  const subjects = [{ kind: 'actor' as const, id: member.actorId }];
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    expect(
      (
        await issueGrant(tx, [], {
          subject: subjects[0]!,
          collection: 'task',
          action: 'read',
          scope: { kind: 'party', id: w.client },
          parentGrantId: null,
          grantedByActorId: w.ada.actorId,
        })
      ).ok,
    ).toBe(true);
  });
  expect(await reaches(w, subjects)).toBe(true);
  await w.db.admin.execute(
    'update public.actors set active = false, deactivated_at = now() where id = $1',
    [member.actorId],
  );
  expect(await reaches(w, subjects)).toBe(false);
});

it.each(['agent', 'worker', 'group'] as const)(
  'a %s subject cannot use a party grant as staff task access',
  async (kind) => {
    const id = randomUUID();
    const subject = { kind: kind === 'group' ? ('group' as const) : ('actor' as const), id };
    await w.db.app.withBusiness(w.alpha, async (tx) => {
      if (kind !== 'group')
        await tx.query('insert into public.actors (business_id, id, kind) values ($1, $2, $3)', [
          w.alpha,
          id,
          kind,
        ]);
      expect(
        (
          await issueGrant(tx, [], {
            subject,
            collection: 'task',
            action: 'read',
            scope: { kind: 'party', id: w.client },
            parentGrantId: null,
            grantedByActorId: w.ada.actorId,
          })
        ).ok,
      ).toBe(true);
      expect(await readableScope(tx, [subject], 'task', 'read')).toEqual({
        business: false,
        records: [],
      });
    });
    expect(await reaches(w, [subject])).toBe(false);
  },
);

it.each(['unknown role', 'ended membership'] as const)(
  '%s does not inherit client task access',
  async (boundary) => {
    const { member } = await scopedMember(w);
    expect(await reaches(w, personSubjects(member))).toBe(true);
    if (boundary === 'unknown role')
      await w.db.admin.execute(
        "update public.memberships set role_key = 'contractor' where person_id = $1",
        [member.personId],
      );
    else
      await w.db.admin.execute(
        'update public.memberships set active = false, ended_at = now() where person_id = $1',
        [member.personId],
      );
    expect(await reaches(w, personSubjects(member))).toBe(false);
  },
);

it('a credential keeps client task reach only for its ticked read key', async () => {
  const { member } = await scopedMember(w);
  expect(await reaches(w, [{ kind: 'person', id: member.personId, within: ['task:read'] }])).toBe(
    true,
  );
  expect(await reaches(w, [{ kind: 'person', id: member.personId, within: ['task:write'] }])).toBe(
    false,
  );
});

it('a trashed task and a non-task client slot cannot satisfy a party task read', async () => {
  const { member } = await scopedMember(w);
  const trashed = await clientTask(w, w.client);
  await w.db.admin.execute(
    'update public.records set deleted_at = now(), deleted_by_actor_id = $2, trash_batch_id = gen_random_uuid() where id = $1',
    [trashed, w.ada.actorId],
  );
  expect(await reaches(w, personSubjects(member), trashed)).toBe(false);
  const [type] = await w.db.admin.execute<{ readonly id: string }>(
    "select id from public.record_types where business_id = $1 and key <> 'task' limit 1",
    [w.alpha],
  );
  if (type === undefined) throw new Error('non-task type missing');
  const other = randomUUID();
  await w.db.admin.execute(
    'insert into public.records (business_id, id, record_type_id) values ($1, $2, $3)',
    [w.alpha, other, type.id],
  );
  await plantClientSlot(other);
  expect(await reaches(w, personSubjects(member), other)).toBe(false);
  expect(
    await w.db.app.withBusiness(
      w.alpha,
      async (tx) =>
        await readableRecordIds(tx, personSubjects(member), {
          collection: 'task',
          action: 'read',
          recordTypeId: type.id,
        }),
    ),
  ).toEqual([]);
});

it('a foreign task with the same client slot is outside the grant business', async () => {
  const { member } = await scopedMember(w);
  const foreign = await w.fresh(w.bravo, w.bravoOwner, 'Foreign client marker');
  await plantClientSlot(foreign);
  expect(await reaches(w, personSubjects(member), foreign)).toBe(false);
});

it('named boards, attribution admission and the change feed share client task reach', async () => {
  const { member } = await scopedMember(w);
  const board = await executeRead(w.db.app, w.alpha, member.presented, {
    read: 'task.board',
    board: w.task,
  });
  expect(isCommandRefusal(board)).toBe(false);
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    const scopes = await coveredScopes(tx, personSubjects(member), {
      collection: 'task',
      action: 'read',
    });
    expect(scopes.business).toBe(false);
    expect(scopes.records).toContain(w.task);
    const changes = await changesSince(tx, personSubjects(member), '0');
    expect(changes).not.toBe('POINT_INVALID');
    if (changes === 'POINT_INVALID') throw new Error('valid point refused');
    expect(changes.changes.map((row) => row.id)).toContain(w.task);
  });
});

it('a task moved to another client leaves the board and refuses timing on its next call', async () => {
  const { member } = await scopedMember(w);
  const task = await clientTask(w, w.client);
  expect(await reaches(w, personSubjects(member), task)).toBe(true);
  const [row] = await w.db.admin.execute<{ readonly revision: number }>(
    'select revision from public.records where id = $1',
    [task],
  );
  const moved = await w.as(w.alpha, w.ada, {
    command: 'task.set_party',
    recordId: task,
    expectedRevision: Number(row?.revision),
    fields: { client: w.other },
  });
  expect(outcomeOf(moved)).toEqual({ applied: true });
  expect(outcomeOf(await w.as(w.alpha, member, { command: 'time.start', taskId: task }))).toEqual({
    code: 'NOT_FOUND',
    names: [],
  });
  const board = await executeRead(w.db.app, w.alpha, member.presented, {
    read: 'task.board',
    board: null,
  });
  expect(JSON.stringify(board)).not.toContain(task);
});

it('access ended before a timer start prevents the write', async () => {
  const { member } = await scopedMember(w);
  await w.db.app.withBusiness(
    w.alpha,
    async (tx) => await grantTo(tx, w.ada, 'manage', undefined, false, 'access'),
  );
  const ended = await w.as(w.alpha, w.ada, { command: 'access.end', holderId: member.personId });
  expect(outcomeOf(ended)).toEqual({ applied: true });
  const before = await w.entries(w.task);
  expect(
    isCommandRefusal(await w.as(w.alpha, member, { command: 'time.start', taskId: w.task })),
  ).toBe(true);
  expect(await w.entries(w.task)).toEqual(before);
});

/** Plant a hostile slot on the isolated test database, keeping every constraint active. */
async function plantClientSlot(id: string): Promise<void> {
  await w.db.admin.transaction(async (execute) => {
    await execute('alter table public.records disable trigger records_project_slots');
    await execute('update public.records set uuid_7 = $2 where id = $1', [id, w.client]);
    await execute('alter table public.records enable trigger records_project_slots');
  });
}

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
    const exact = await enrol(w.db.app, w.alpha, 'exact map reader');
    await w.db.app.withBusiness(
      w.alpha,
      async (tx) => await grantTo(tx, exact, 'read', { kind: 'record', id: map }),
    );
    const control = await executeRead(w.db.app, w.alpha, exact.presented, { read, recordId: map });
    expect(isCommandRefusal(control)).toBe(false);
    expect(JSON.stringify(control)).toContain(ticket);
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
  });
  expect(isCommandRefusal(read)).toBe(false);
  expect(JSON.stringify(read)).not.toContain(ticket);
});
