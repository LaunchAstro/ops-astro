// SPDX-License-Identifier: AGPL-3.0-only
//
// What `discovery-matches-admission.test.ts` asks the real doors with: one business, one client
// with one task, a member and a person outside the business who hold nothing, and the body each
// call needs to reach its grant check. Every ask issues its grants, asks, and rolls back.

import { randomUUID } from 'node:crypto';
import { createFreshDatabase, type FreshDatabase } from '../support/fresh-database.ts';
import { insertActor, insertBusiness, insertLogin, insertPerson } from '../identity/fixture.ts';
import { enrol, grantTo, installSpine, type Member } from './fixture.ts';
import { PROPOSAL } from '../acceptance/role-case-bodies.ts';
import { seedForeignReference } from '../acceptance/reference-bodies.ts';
import type { BusinessId, TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';
import type { Session } from '../../packages/core-records/src/identity/login-resolution.ts';
import type { Action } from '../../packages/core-records/src/authority/grants.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import type {
  CommandDeclaration,
  CommandName,
  HeldGrant,
} from '../../packages/core-wire/src/index.ts';

export type Body = Readonly<Record<string, unknown>>;
export type Standing = 'member' | 'outsider';

export interface World {
  readonly db: FreshDatabase;
  readonly business: BusinessId;
  readonly client: string;
  /** The client's task most calls name, and two of its others whose proposals were made. */
  readonly task: string;
  readonly live: { readonly task: string; readonly lineage: string };
  readonly ended: { readonly task: string; readonly lineage: string };
  readonly sessions: Readonly<Record<Standing, Session>>;
  readonly references: Readonly<Record<Standing, string>>;
  readonly conversations: readonly string[];
}

const keyOf = (key: string): { collection: string; action: Action } => {
  const [collection = '', action = ''] = key.split(':');
  return { collection, action: action as Action };
};

/** The made-up id of a row this world does not hold: the call is judged before it is looked up. */
export const NO_ROW = '00000000-0000-4000-8000-00000000000a';

async function outsideThe(business: BusinessId, db: FreshDatabase): Promise<Member> {
  return await db.app.withBusiness(business, async (tx) => {
    const personId = await insertPerson(tx, 'A client');
    const actorId = await insertActor(tx, personId);
    await insertLogin(tx, `outside-${randomUUID()}`);
    return { personId, actorId, presented: { provider: 'supabase', subject: 'outside' } };
  });
}

const sessionOf = (business: string, person: Member, roleKey: string | null): Session => {
  const now = Math.floor(Date.now() / 1000);
  return {
    businessId: business,
    loginId: randomUUID(),
    personId: person.personId,
    actorId: person.actorId,
    roleKey,
    assurance: { level: 'aal2', signedInAt: now, factorAt: now },
  };
};

/** A grant's scope id: the client, or the task the call is about. */
export const scopeId = (
  world: World,
  kind: HeldGrant['scope']['kind'],
  task: string,
): string | null => (kind === 'business' ? null : kind === 'party' ? world.client : task);

type Run = (command: CommandName, body: Body) => Promise<Readonly<Record<string, unknown>>>;

/** The admin who makes the world's rows, through the real commands. */
async function adminOf(
  db: FreshDatabase,
  business: BusinessId,
): Promise<{ readonly admin: Member; readonly run: Run }> {
  const admin = await enrol(db.app, business, 'admin');
  await db.app.withBusiness(business, async (tx) => {
    for (const key of [
      ...['read', 'write', 'share', 'decide'].map((action) => `task:${action}`),
      'record:write',
    ]) {
      const { collection, action } = keyOf(key);
      // eslint-disable-next-line no-await-in-loop -- one grant after another, on one transaction
      await grantTo(tx, admin, action, undefined, false, collection);
    }
  });
  const run: Run = async (command, body) => {
    const sent = { command, operationId: randomUUID(), ...body };
    const result = await executeCommand(db.app, business, admin.presented, 'api', sent as never);
    if ('refused' in result) throw new Error(`the world: ${command} refused ${result.code}`);
    return { ...result.detail, recordId: result.recordId, revision: result.revision };
  };
  return { admin, run };
}

/** A client, its task, and its two tasks with a proposal: one live, one cancelled. */
async function workOf(run: Run): Promise<Pick<World, 'client' | 'task' | 'live' | 'ended'>> {
  const client = String((await run('client.create', { name: 'A client' }))['recordId']);
  const taskOf = async (title: string) => {
    const made = await run('task.create', { fields: { title } });
    const recordId = String(made['recordId']);
    const placed = await run('task.set_party', {
      recordId,
      expectedRevision: made['revision'],
      fields: { client },
    });
    return { recordId, expectedRevision: placed['revision'] };
  };
  const proposed = async (title: string) => {
    const task = await taskOf(title);
    const made = await run('task.propose', { ...task, ...PROPOSAL });
    return { task: task.recordId, lineage: String(made['lineageId']) };
  };
  const { recordId: task } = await taskOf('A task of the client');
  const live = await proposed('A task with a live proposal');
  const ended = await proposed('A task whose proposal was cancelled');
  await run('task.cancel', { recordId: ended.task, lineageId: ended.lineage, reason: 'ended' });
  return { client, task, live, ended };
}

async function conversationOn(
  db: FreshDatabase,
  business: BusinessId,
  task: string,
  owner: Member,
): Promise<string> {
  const id = randomUUID();
  await db.app.withBusiness(business, async (tx) => {
    await tx.query(
      `insert into conversations
         (business_id, id, owner_actor_id, owner_person_id, title, scope_kind, scope_record_id)
       values ($1, $2, $3, $4, 'A conversation', 'task', $5)`,
      [business, id, owner.actorId, owner.personId, task],
    );
  });
  return id;
}

export async function createWorld(): Promise<World> {
  const db = await createFreshDatabase({ part: 'discovery' });
  const business = (await insertBusiness(db.app, 'alpha')) as BusinessId;
  await installSpine(db.app, business);
  const { admin, run } = await adminOf(db, business);
  const work = await workOf(run);
  const member = await enrol(db.app, business, 'member');
  const outsider = await outsideThe(business, db);
  return {
    db,
    business,
    ...work,
    sessions: {
      member: sessionOf(business, member, 'member'),
      outsider: sessionOf(business, outsider, null),
    },
    references: {
      member: await seedForeignReference(db.admin, business, work.client, member),
      outsider: await seedForeignReference(db.admin, business, work.client, outsider),
    },
    conversations: [
      await conversationOn(db, business, work.task, member),
      await conversationOn(db, business, work.task, admin),
    ],
  };
}

class RolledBack extends Error {}

/** `ask` on a transaction in which the caller holds exactly `grants`, then rolled back. */
export async function holding<T>(
  world: World,
  session: Session,
  grants: readonly HeldGrant[],
  ask: (tx: TenantQuery) => Promise<T>,
): Promise<T> {
  const answered: T[] = [];
  const person = { personId: session.personId, actorId: session.actorId } as Member;
  await world.db.app
    .withBusiness(world.business, async (tx) => {
      for (const { key, scope } of grants) {
        const { collection, action } = keyOf(key);
        // eslint-disable-next-line no-await-in-loop -- one grant after another, on one transaction
        await grantTo(tx, person, action, scope, false, collection);
      }
      answered.push(await ask(tx));
      throw new RolledBack();
    })
    .catch((cause: unknown) => {
      if (!(cause instanceof RolledBack)) throw cause;
    });
  return answered[0] as T;
}

/** The task a call is about: the one its record-scoped grants are on. */
export function taskFor(world: World, name: CommandName): string {
  if (name === 'task.cancel') return world.live.task;
  return name === 'task.restart' ? world.ended.task : world.task;
}

const HANDLER_BODIES: Readonly<Partial<Record<CommandName, Body>>> = {
  'client.set_ai_permission': { enabled: false },
  // One word for itself is refused once the task is read, so this world needs no site.
  'live_correction.request': { page: 'about', word: 'friendly', replacement: 'friendly' },
  'onboarding.start': { templateKey: 'standard' },
  'task.cancel': { reason: 'the test cancels it' },
  'task.duplicate': { title: 'A copy', stepNames: [] },
  'task.propose': PROPOSAL,
  'time.log': { duration: '30m' },
};

/** The body of a write: each identifier its row takes, naming this world's rows where it has one. */
export function writeBody(world: World, session: Standing, row: CommandDeclaration): Body {
  const { name } = row;
  const lineage = name === 'task.restart' ? world.ended.lineage : world.live.lineage;
  const named: Readonly<Record<string, string>> = {
    recordId: name.startsWith('record.') ? world.client : taskFor(world, name),
    clientId: world.client,
    clientRecordId: world.client,
    taskId: world.task,
    lineageId: lineage,
    referenceId: world.references[session],
  };
  const revoked: Readonly<Partial<Record<CommandName, readonly string[]>>> = {
    'delegation.revoke': ['delegationId'],
    'grant.revoke': ['grantId'],
  };
  const fields = revoked[name] ?? row.untargetedIdentifiers ?? ['recordId'];
  return {
    operationId: randomUUID(),
    ...Object.fromEntries(fields.map((field) => [field, named[field] ?? NO_ROW])),
    ...(name === 'task.duplicate' ? { client: world.client } : {}),
    ...HANDLER_BODIES[name],
  };
}

const ZONED = { from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z' };
const PARTY = { name: 'A name', address: 'An address' };

/** The bodies a read is asked with: it is permitted when any of them is served. */
export function readBodies(world: World, standing: Standing, name: CommandName): readonly Body[] {
  const { client, task } = world;
  const bodies: Readonly<Partial<Record<CommandName, readonly Body[]>>> = {
    'automation.history': [{ activationId: NO_ROW }],
    'chat.messages': [{ conversationId: NO_ROW }],
    'client.ai_permission': [{ clientId: client }],
    'client_login.get': [{ clientId: client }],
    'conversation.read': world.conversations.map((conversationId) => ({ conversationId })),
    'definition.attribution': [{ digest: 'a'.repeat(64) }],
    'docs.page': [{ pageId: NO_ROW }],
    'finance.agent_costs': [ZONED],
    'live_correction.read': [{ correctionId: NO_ROW }],
    'live_correction.receipts': [{ correctionId: NO_ROW }],
    'map.frontier': [{ recordId: task }],
    'map.view': [{ recordId: task }],
    'preset.plan': [{ recordTypeKey: 'task', presetKey: 'p', fields: [] }],
    'privacy.draft_breach_notices': [
      { incidentId: NO_ROW, oaic: PARTY, people: [PARTY], containment: 'c', steps: 's' },
    ],
    'questionnaire.get': [{ clientId: client }],
    'questionnaire.handoff': [{ clientId: client }],
    'record.get': [{ recordId: client }],
    'reference.list': [{ clientId: client }],
    'reference.sign_read': [{ referenceId: world.references[standing] }],
    'review.picture': [{ pictureId: NO_ROW }],
    'review.read': [{ reviewId: NO_ROW }],
    'task.board': [{ board: null }],
    'task.execution': [{ recordId: task }],
    'task.ledger': [{ timeZone: 'Australia/Brisbane' }],
    'task.mentionable': [{ recordId: task }],
    'task.read': [{ recordId: task }],
    'task.receipt': [{ attemptId: NO_ROW }],
    'task.search': [{ query: 'task' }],
    'time.mine': [{ since: '2026-01-01T00:00:00Z', until: '2026-01-08T00:00:00Z' }],
    'trace.read': [{ recordId: task }],
  };
  return bodies[name] ?? [{}];
}

export async function revisionOf(tx: TenantQuery, id: string): Promise<number> {
  const [row] = await tx.query<{ readonly revision: string }>(
    'select revision::text as revision from public.records where business_id = $1 and id = $2',
    [tx.businessId, id],
  );
  return Number(row?.revision);
}
