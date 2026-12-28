// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: A changed reaction stamps and signals only its conversation once per commit. No-op, replay, refusal and rollback leave no signal.
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { executeCommand, runCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { withSession } from '../../packages/core-records/src/identity/login-resolution.ts';
import {
  connectListener,
  type Listener,
  type TenantQuery,
} from '../../packages/core-records/src/tenancy/database.ts';
import { insertBusiness } from '../identity/fixture.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { enrol, grantTo, installSpine, type Member } from './fixture.ts';

let db: FreshDatabase;
let listener: Listener;
let business: string;
let author: Member;
let reader: Member;
let conversationId: string;
let messageId: string;
let connections = 0;
let marker: { id: string; done: () => void } | undefined;
const heard: string[] = [];

async function staff(tenant: string, name: string) {
  const member = await enrol(db.app, tenant, name);
  await db.app.withBusiness(tenant, async (tx) => {
    await grantTo(tx, member, 'comment', undefined, false, 'chat');
  });
  return member;
}

async function setup() {
  db = await createFreshDatabase({ part: 'react_live' });
  business = await insertBusiness(db.app, 'alpha');
  await installSpine(db.app, business);
  author = await staff(business, 'author');
  reader = await staff(business, 'reader');
  listener = connectListener(db.appUrl);
  await listener.listen(
    'ops_astro_live',
    (payload) => {
      if (marker !== undefined && payload === marker.id) marker.done();
      else heard.push(payload);
    },
    () => {
      connections += 1;
    },
  );
}

// The marker arrives after all notifications from earlier commits on this channel.
// The marker comes from the fixture owner. No command sends it.
async function drain() {
  const id = randomUUID();
  const delivered = new Promise<void>((done) => {
    marker = { id, done };
  });
  await db.admin.execute("select pg_notify('ops_astro_live', $1)", [id]);
  await delivered;
  marker = undefined;
  expect(connections, 'uninterrupted LISTEN').toBe(1);
  const topic = `${business}:conversation:${conversationId}`;
  return heard.splice(0).map((payload) => (payload === topic ? 'conversation' : 'unexpected'));
}

// The fresh database has one conversation and no tasks. Check the entire set of subjects.
async function stamp() {
  const rows = await db.admin.execute<{ target: boolean; xid: string }>(
    `select business_id = $1 and subject_kind = 'conversation' and subject_id = $2 as target,
            changed_xid::text as xid from public.live_changes`,
    [business, conversationId],
  );
  expect(rows).toHaveLength(1);
  if (rows[0]?.target !== true) throw new Error('Wrong live subject');
  return rows[0].xid;
}

async function newMessage() {
  const sent = await executeCommand(db.app, business, author.presented, 'api', {
    command: 'chat.send_direct',
    operationId: randomUUID(),
    teammateId: reader.personId,
    body: 'Synthetic message',
  });
  if (isCommandRefusal(sent)) throw new Error(sent.code);
  conversationId = String(sent.detail['conversationId']);
  messageId = String(sent.detail['commentId']);
  expect(await drain(), 'direct message control').toEqual(['conversation']);
  expect(await stamp()).toMatch(/^\d+$/u);
  expect(await reactions(reader)).toEqual([]);
}

function intent(present: boolean, emoji = '👍') {
  return { command: 'chat.react', operationId: randomUUID(), messageId, emoji, present } as const;
}

async function apply(request: ReturnType<typeof intent>, member = reader) {
  const answer = await executeCommand(db.app, business, member.presented, 'api', request);
  if (isCommandRefusal(answer)) throw new Error(answer.code);
  expect(answer.detail).toEqual({ conversationId, messageId });
}

async function reactions(member: Member) {
  const result = await executeRead(db.app, business, member.presented, {
    read: 'chat.messages',
    conversationId,
  });
  if (isCommandRefusal(result)) throw new Error(result.code);
  if (!('messages' in result && 'lastRead' in result)) throw new Error('Expected chat.messages');
  return result.messages.find((row) => row.id === messageId)?.reactions;
}

// Two physical updates to the same stamp in one transaction would have the same xid.
// Its tuple version distinguishes them even when PostgreSQL folds identical notifications.
async function inside(tx: TenantQuery) {
  const [row] = await tx.query<{
    xid: string;
    version: string;
    count: number;
    stamped: boolean;
  }>(
    `select pg_current_xact_id()::text as xid, c.ctid::text as version,
            c.changed_xid = pg_current_xact_id() as stamped,
            (select count(*)::int from public.chat_reactions
              where business_id = $1 and message_id = $3 and person_id = $4) as count
       from public.live_changes c
      where c.business_id = $1 and c.subject_kind = 'conversation' and c.subject_id = $2`,
    [business, conversationId, messageId, reader.personId],
  );
  if (row === undefined) throw new Error('No conversation stamp');
  return row;
}

// A reaction must not fake a message edit or move a read marker to fire an older trigger.
async function recordVersions() {
  const rows = await db.admin.execute<{ id: string; version: string }>(
    `select id, ctid::text as version from public.records
      where business_id = $1 and id in ($2, $3)
      union all
     select person_id, ctid::text from public.team_conversation_members
      where business_id = $1 and conversation_id = $2 order by 1`,
    [business, conversationId, messageId],
  );
  return rows.map((row) => row.version);
}

async function addAndRemove() {
  const original = await recordVersions();
  expect(original).toHaveLength(4);
  const before = await stamp();
  await apply(intent(true));
  const added = await stamp();
  const addSignals = await drain();
  expect(await reactions(author)).toEqual([{ emoji: '👍', count: 1, mine: false }]);
  expect(await reactions(reader)).toEqual([{ emoji: '👍', count: 1, mine: true }]);

  await apply(intent(false));
  const removed = await stamp();
  const removeSignals = await drain();
  expect(await reactions(author)).toEqual([]);
  expect(await recordVersions()).toEqual(original);
  const changes = {
    addMoved: added !== before,
    addSignals,
    removeMoved: removed !== added,
    removeSignals,
  };
  expect(changes, `effects ${JSON.stringify(changes)}`).toEqual({
    addMoved: true,
    addSignals: ['conversation'],
    removeMoved: true,
    removeSignals: ['conversation'],
  });
}

async function noChanges() {
  const add = intent(true);
  await apply(add);
  await drain();
  const present = await stamp();
  await apply(intent(true));
  await apply(intent(false), author);
  expect(await reactions(reader)).toEqual([{ emoji: '👍', count: 1, mine: true }]);
  expect(await stamp()).toBe(present);
  expect(await drain()).toEqual([]);

  await apply(intent(false));
  await drain();
  const absent = await stamp();
  await apply(intent(false));
  await apply(add);
  expect(await reactions(author)).toEqual([]);
  expect(await stamp()).toBe(absent);
  expect(await drain()).toEqual([]);
}

async function refusal(tenant: string, member: Member, emoji = '👍') {
  const request = intent(true, emoji);
  const answer = await executeCommand(db.app, tenant, member.presented, 'api', request);
  return isCommandRefusal(answer) ? answer.code : 'applied';
}

async function refusals() {
  const outsider = await staff(business, 'outside');
  const other = await insertBusiness(db.app, 'bravo');
  await installSpine(db.app, other);
  const foreign = await staff(other, 'foreign');
  const before = await stamp();
  expect(await refusal(business, outsider)).toBe('NOT_FOUND');
  expect(await refusal(other, foreign)).toBe('NOT_FOUND');
  expect(await refusal(business, reader, 'unsupported')).toBe('FIELD_VALUE_INVALID');
  expect(await reactions(author)).toEqual([]);
  expect(await stamp()).toBe(before);
  expect(await drain()).toEqual([]);
}

async function oneCommit() {
  const before = await stamp();
  const result = await withSession(db.app, business, reader.presented, async (tx, session) => {
    const write = async (emoji: string) => {
      const answer = await runCommand(tx, session, 'api', intent(true, emoji), reader.presented);
      if (isCommandRefusal(answer)) throw new Error(answer.code);
      return await inside(tx);
    };
    const first = await write('👍');
    const second = await write('🎉');
    expect(first.count).toBe(1);
    expect(second.count).toBe(2);
    expect(second.version).toBe(first.version);
    expect(await stamp()).toBe(before);
    expect(await drain()).toEqual([]);
    return first;
  });
  if ('refused' in result) throw new Error(result.code);
  const signals = await drain();
  const committed = await stamp();
  expect(await reactions(author)).toHaveLength(2);
  const changes = { writer: result.stamped && committed === result.xid, signals };
  expect(changes, `effects ${JSON.stringify(changes)}`).toEqual({
    writer: true,
    signals: ['conversation'],
  });
}

async function rollback() {
  const before = await stamp();
  const cancel = new Error('deliberate rollback');
  let stamped = false;
  const attempt = withSession(db.app, business, reader.presented, async (tx, session) => {
    const answer = await runCommand(tx, session, 'api', intent(true), reader.presented);
    if (isCommandRefusal(answer)) throw new Error(answer.code);
    const pending = await inside(tx);
    expect(pending.count).toBe(1);
    stamped = pending.stamped;
    expect(await stamp()).toBe(before);
    expect(await drain()).toEqual([]);
    throw cancel;
  });
  await expect(attempt).rejects.toBe(cancel);
  expect(await stamp()).toBe(before);
  expect(await drain()).toEqual([]);
  expect(await reactions(author)).toEqual([]);
  expect(stamped, `effects ${JSON.stringify({ stamped })}`).toBe(true);
}

describe.skipIf(databaseUrlFromEnvironment() === undefined)('chat.react on Postgres', () => {
  beforeAll(setup, 180_000);
  beforeEach(newMessage);
  afterAll(async () => {
    try {
      await listener?.close();
    } finally {
      await db?.drop();
    }
  });

  afterEach(() => {
    const notified = db.log.entries.some(
      (entry) => entry.source === 'runtime' && /\bnotify\b|pg_notify/iu.test(entry.text),
    );
    expect(notified, 'RN-01 runtime SQL').toBe(false);
  });

  it('stamps and signals each add and removal and serves the member view', addAndRemove);
  it('keeps repeated states, removal by a different person and replay silent', noChanges);
  it('leaves no reaction, stamp change or signal on refusal', refusals);
  it('stamps once for two actual changes to one conversation in one commit', oneCommit);
  it('rolls back an applied reaction and its pending stamp without publishing', rollback);
});
