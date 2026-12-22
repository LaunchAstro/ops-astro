// SPDX-License-Identifier: AGPL-3.0-only
//
// A business for the hosted live signals (#1277): a task type and a
// conversation type, two people (each a member with an acting identity and a
// login), two clients' tasks, a map with a ticket on it, and a conversation
// both people belong to. Written through the application role inside the
// tenancy wrapper, with made-up names only. The signals the database sent are
// read back from `realtime.messages`, where the shim stores them.

import { randomUUID } from 'node:crypto';
import type {
  AdminConnection,
  Database,
  TenantQuery,
} from '../../packages/core-records/src/tenancy/database.ts';
import { installTaskSpine } from '../../packages/core-records/src/tasks/install.ts';
import {
  insertActor,
  insertBusiness,
  insertLogin,
  insertMapping,
  insertMembership,
  insertPerson,
} from '../identity/fixture.ts';

export interface LivePerson {
  readonly person: string;
  readonly actor: string;
  readonly login: string;
}

export interface LiveWorld {
  readonly id: string;
  readonly taskType: string;
  readonly commentType: string;
  readonly chatType: string;
  readonly ada: LivePerson;
  readonly ben: LivePerson;
  /** Two clients, each with one task. */
  readonly clients: readonly [string, string];
  readonly tasks: readonly [string, string];
  /** A map and a ticket on it. */
  readonly map: string;
  readonly ticket: string;
  readonly conversation: string;
}

export interface Signal {
  readonly topic: string;
  readonly event: string;
  readonly payload: Record<string, unknown>;
}

/** Every topic the emitter may name: ids only, never a name (director, 7 Dec 09:47Z). */
export const TOPIC_SHAPE: RegExp =
  /^live:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:(?:board|settings|clients|services|docs|access|people|secrets|automation|connections|operations|finance|allowance|corrections|timing|(?:party|map|task|conversation|person|client|questionnaire|client-login|review|agent-conversation|finance|connections|secrets|correction|account|agents|agent-history):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/u;

export const topicOf = (business: string, ...parts: string[]): string =>
  ['live', business, ...parts].join(':');

async function livePerson(tx: TenantQuery, name: string): Promise<LivePerson> {
  const person = await insertPerson(tx, name);
  const actor = await insertActor(tx, person);
  await insertMembership(tx, person);
  const login = await insertLogin(tx, randomUUID());
  await insertMapping(tx, login, person, actor);
  return { person, actor, login };
}

/** A record of `type`, its client (`data.client`, slot `uuid_7`) and its map (`data.parent`, slot `uuid_4`) where given. */
export async function insertRecord(
  tx: TenantQuery,
  type: string,
  data: Record<string, unknown>,
  where: { readonly client?: string; readonly map?: string } = {},
): Promise<string> {
  const id = randomUUID();
  const placed = {
    ...data,
    ...(where.client === undefined ? {} : { client: where.client }),
    ...(where.map === undefined ? {} : { parent: where.map }),
  };
  await tx.query(
    `insert into public.records (business_id, id, record_type_id, data) values ($1, $2, $3, $4)`,
    [tx.businessId, id, type, placed],
  );
  return id;
}

export async function liveWorld(app: Database, key: string): Promise<LiveWorld> {
  const id = await insertBusiness(app, key);
  return await app.withBusiness(id, async (tx) => {
    const spine = await installTaskSpine(tx);
    const taskType = spine.taskTypeId;
    const commentType = String(spine.taskCommentTypeId);
    const [chat] = await tx.query<{ id: string }>(
      `select id from public.record_types where business_id = $1 and key = 'team_conversation'`,
      [tx.businessId],
    );
    const chatType = String(chat?.id);
    const ada = await livePerson(tx, 'Ada Example');
    const ben = await livePerson(tx, 'Ben Example');
    const clients: [string, string] = [randomUUID(), randomUUID()];
    const tasks: [string, string] = [
      await insertRecord(tx, taskType, { title: 'made-up one' }, { client: clients[0] }),
      await insertRecord(tx, taskType, { title: 'made-up two' }, { client: clients[1] }),
    ];
    const map = await insertRecord(tx, taskType, { title: 'made-up map', type: 'map' });
    const ticket = await insertRecord(tx, taskType, { title: 'made-up ticket' }, { map });
    const conversation = await insertRecord(tx, chatType, { title: 'made-up chat' });
    for (const member of [ada, ben]) {
      // oxlint-disable-next-line no-await-in-loop -- one transaction's statements, in order
      await tx.query(
        `insert into public.team_conversation_members (business_id, conversation_id, person_id)
         values ($1, $2, $3)`,
        [tx.businessId, conversation, member.person],
      );
    }
    return {
      id,
      taskType,
      commentType,
      chatType,
      ada,
      ben,
      clients,
      tasks,
      map,
      ticket,
      conversation,
    };
  });
}

/** The signals sent since the last `clearSignals`, oldest first. */
export async function signals(admin: AdminConnection): Promise<Signal[]> {
  return [
    ...(await admin.execute<Signal>(
      `select topic, event, payload from realtime.messages
        where topic like 'live:%' order by inserted_at, topic, event`,
    )),
  ];
}

export async function clearSignals(admin: AdminConnection): Promise<void> {
  await admin.execute(`delete from realtime.messages where topic like 'live:%'`);
}

/** Each topic and event sent, in order, as `event topic`. */
export const said = (sent: readonly Signal[]): string[] =>
  sent.map((signal) => `${signal.event} ${signal.topic}`);

/** Claims as the API mints them (#1277 PR 2): this issuer and audience, five minutes. */
export function minted(
  business: string,
  topics: readonly string[],
  over: Record<string, unknown> = {},
): Record<string, unknown> & { sub: string } {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: 'ops-astro-live',
    aud: 'ops-live',
    role: 'ops_astro_live_receiver',
    sub: randomUUID(),
    iat: now,
    exp: now + 300,
    ops_live: { b: business, t: topics },
    ...over,
  };
}

/** Whether the receive policies on `realtime.messages` let `claims` hear `topic`, asked as Realtime asks. */
export async function mayReceive(
  admin: AdminConnection,
  topic: string,
  claims: Record<string, unknown>,
): Promise<boolean> {
  let seen = false;
  try {
    await admin.transaction(async (execute) => {
      const [probe] = await execute<{ id: string }>(
        `insert into realtime.messages (topic, extension, event, payload, private)
         values ($1, 'broadcast', 'probe', '{}'::jsonb, true) returning id`,
        [topic],
      );
      await execute(
        claims['role'] === 'ops_astro_live_receiver'
          ? 'set local role ops_astro_live_receiver'
          : 'set local role authenticated',
      );
      await execute(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
      await execute(`select set_config('realtime.topic', $1, true)`, [topic]);
      const rows = await execute('select 1 from realtime.messages where id = $1', [probe?.id]);
      seen = rows.length === 1;
      throw new Error('probe done');
    });
  } catch (cause) {
    if ((cause as Error).message !== 'probe done') throw cause;
  }
  return seen;
}
