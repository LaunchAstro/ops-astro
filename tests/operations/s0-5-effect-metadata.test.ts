// SPDX-License-Identifier: AGPL-3.0-only
//
// S0-5, the effect metadata proved rather than trusted: every command in the
// catalogue is run once on its positive fixture (the role-case harness's
// recipes), and the tables whose rows changed are compared with the record
// kinds it declares. An undeclared write fails; so does a kind declared
// business-internal whose table reaches a task or a client through its
// foreign keys, since a row holding a task's id is a client-scoped write.
// The act's own bookkeeping (its audit event, its operation row, the bearer's
// verification and the live change record) is the same for every call and is
// not a record kind.
// A declared kind that is no table fails too, so a misspelt one cannot pass. Two commands have no
// recipe of their own (a grant id, a live delegation) and get one here. The paths a positive fixture
// misses are `s0-5-effect-plan-paths` (SEC3BFINAL L1 to L3) and `s0-5-effect-money-paths`.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { raiseInboxItem } from '../../packages/core-records/src/index.ts';
import {
  COMMAND_EFFECTS,
  COMMAND_SURFACE,
  type CommandDeclaration,
} from '../../packages/core-wire/src/index.ts';
import { createHarness, type Harness } from '../acceptance/role-case-harness.ts';
import { type Prepared } from '../acceptance/role-case-bodies.ts';
import { enrolCaller } from '../acceptance/cast.ts';
import { clientAiCaller } from '../acceptance/client-ai-caller.ts';
import { teamTimersCaller } from '../acceptance/team-timers-caller.ts';
import { serverUrl } from '../acceptance/world.ts';
import { grantTo, type Member } from '../commands/fixture.ts';
import { AGENT_ONLY } from './s0-5-agent-only.ts';
import { changed, fingerprint, undeclared } from './s0-5-effect-diff.ts';
import { EXACT, ON_A_PATH } from './s0-5-effect-on-a-path.ts';
import { referenceAwareBody, scannedCall, withReferences } from './s0-5-effect-reference.ts';

if (serverUrl === undefined) {
  console.warn('operations/s0-5-effect-metadata: DATABASE_URL is unset, so nothing below ran.');
}

let harness: Harness;

/** Tables that reach `records` (tasks) or `clients` through their foreign keys. */
async function clientScoped(): Promise<ReadonlySet<string>> {
  const rows = await harness.world.db.admin.execute<{ readonly name: string }>(
    `with recursive fk as (
       select distinct c.relname as t, r.relname as ref
         from pg_constraint k
         join pg_class c on c.oid = k.conrelid
         join pg_class r on r.oid = k.confrelid
         join pg_namespace n on n.oid = c.relnamespace
        where k.contype = 'f' and n.nspname = 'public' and c.relname <> r.relname
     ), reach(t) as (
       select 'records'::name union select 'clients'::name
       union select fk.t from fk join reach on fk.ref = reach.t
     )
     select t::text as name from reach`,
  );
  return new Set(rows.map((row) => row.name));
}

/**
 * A teammate's message the admin has read and not marked. The recipe marks the admin's own
 * message, which sending already did, up to a time no message carries, so it moves nothing.
 */
async function readNotMarked(): Promise<Prepared> {
  const { db, alpha, ada } = harness.world;
  const chat = { membership: true, actions: ['comment'], collections: ['chat'] } as const;
  const teammate = await enrolCaller(db, alpha, 'alpha', 's05-writes-first', chat);
  const message = { teammateId: ada.personId, body: 'before chat.mark_read' };
  const sent = await harness.asPerson('chat.send_direct', message, 'alpha', teammate);
  if (sent.code !== 'ok') throw new Error(`message before mark refused ${sent.code}`);
  const { conversationId } = sent.body['detail'] as { conversationId: string };
  const read = await harness.asPerson('chat.messages', { conversationId });
  const upTo = (read.body['messages'] as { at: string }[] | undefined)?.at(-1)?.at;
  if (upTo === undefined) throw new Error(`read before mark answered ${read.code}, no message`);
  return { body: { conversationId, upTo } };
}

/** A message on a fresh task with the admin's own open mention about it (#4055). */
async function mentionedAdmin(): Promise<{ readonly task: string; readonly item: string }> {
  const { db, alpha, ada } = harness.world;
  const task = await harness.freshTask(`s0-5 effects ${randomUUID()}`);
  const said = await harness.asPerson('task.comment', {
    recordId: task.id,
    expectedRevision: task.revision,
    body: 'before the mark',
    audience: 'internal',
  });
  const commentId = String((said.body['detail'] as Record<string, unknown>)['commentId']);
  const item = await db.app.withBusiness(alpha, (tx) =>
    raiseInboxItem(tx, {
      recipientPersonId: String(ada.personId),
      subjectRecordId: task.id,
      reason: 'mention',
      fact: { kind: 'record', id: commentId },
    }),
  );
  return { task: task.id, item };
}

/** The three mark-reads, each with something of the admin's own to close or move. */
const READ_MARKS = new Map<string, () => Promise<Prepared>>([
  ['chat.mark_read', readNotMarked],
  ['inbox.mark_read', async () => ({ body: { itemIds: [(await mentionedAdmin()).item] } })],
  [
    'task.mark_read',
    async () => ({
      body: {
        recordId: (await mentionedAdmin()).task,
        upTo: new Date(Date.now() + 1000).toISOString(),
      },
    }),
  ],
]);

/** The positive recipe, or one made here where it changes nothing or there is none. */
async function bodyFor(declaration: CommandDeclaration): Promise<Prepared> {
  if (declaration.name === 'grant.revoke') {
    const mia = harness.world.mia as unknown as Member;
    const grantId = await harness.world.db.app.withBusiness(
      harness.world.alpha,
      async (tx) => await grantTo(tx, mia, 'comment'),
    );
    return { body: { grantId } };
  }
  if (declaration.name === 'access.grant') {
    // The recipe re-grants a key the member already holds; one client's is new.
    const made = await harness.asPerson('client.create', { name: `s0-5 effects ${randomUUID()}` });
    const clientId = (made.body['detail'] as Record<string, unknown>)['clientId'];
    const holderId = (harness.world.mia as unknown as Member).personId;
    return { body: { holderId, collection: 'task', action: 'read', clientId } };
  }
  if (declaration.name === 'delegation.revoke') {
    const task = await harness.freshTask(`s0-5 effects ${randomUUID()}`);
    const decided = await harness.reserve(task, 'draft_the_effects_reply');
    const reservationId = (decided.body['detail'] as Record<string, unknown>)['reservationId'];
    const picked = await harness.asAgent('task.pickup', { reservationId });
    return {
      body: { delegationId: (picked.body['detail'] as Record<string, unknown>)['delegationId'] },
    };
  }
  if (declaration.name === 'task.revoke_client_share') {
    // The recipe revokes on a task never shared, which changes nothing: share one first.
    const share = COMMAND_SURFACE.find((one) => one.name === 'task.share_with_client');
    if (share === undefined) throw new Error('task.share_with_client is not in the surface');
    const shared = await harness.positiveBody(share);
    if ('exception' in shared) return shared;
    const answer = await harness.asPerson('task.share_with_client', shared.body);
    if (answer.code !== 'ok') throw new Error(`share before revoke refused ${answer.code}`);
    return {
      body: { recordId: shared.body['recordId'], expectedRevision: answer.body['revision'] },
    };
  }
  if (declaration.name === 'chat.join') {
    // The recipe's channel is the admin's own, so a join adds no row: leave it first.
    const channel = await harness.positiveBody(declaration);
    if ('exception' in channel) return channel;
    const left = await harness.asPerson('chat.leave', channel.body);
    if (left.code !== 'ok') throw new Error(`leave before join refused ${left.code}`);
    return channel;
  }
  const mark = READ_MARKS.get(declaration.name);
  if (mark !== undefined) return await mark();
  return await referenceAwareBody(harness, declaration);
}

/**
 * A team invitation's own act: its row reaches a client only through `client_id`, which the
 * table's check (`invitations_client_role`) keeps empty on every invitation but a client's.
 */
const teamInvitation = (name: string, kind: string): boolean =>
  kind === 'invitations' && name.startsWith('invitation.');

/** What is wrong with a declaration before it runs: a kind that is no table, or scoped too narrowly. */
function declaredFaults(
  declaration: CommandDeclaration,
  tables: ReadonlySet<string>,
  scoped: ReadonlySet<string>,
): string[] {
  const { name } = declaration;
  return COMMAND_EFFECTS[name].writes.flatMap((kind) => [
    ...(tables.has(kind.kind) ? [] : [`${name}: declares ${kind.kind}, which is no table`]),
    ...(kind.scope === 'business' && scoped.has(kind.kind) && !teamInvitation(name, kind.kind)
      ? [`${name}: declares ${kind.kind} business-internal; it reaches a task or client`]
      : []),
  ]);
}

/** Runs the command on its fixture and names every table it changed that it does not declare. */
async function runFaults(declaration: CommandDeclaration): Promise<string[]> {
  const { name } = declaration;
  const prepared = await bodyFor(declaration);
  // `model.call` and AW-11's child work answer on the agent prefix only; the person path this
  // proof drives refuses it by design, so its writes are not proved here
  // (batch 3a join; an agent-path proof is owed, SOL-OWED).
  if ('exception' in prepared && AGENT_ONLY.has(name)) return [];
  if ('exception' in prepared) return [`${name}: no fixture (${prepared.exception})`];
  if (name === 'task.purge') await harness.world.db.admin.execute(TRASH_PAST_WINDOW);
  // A client's AI choice is the client's own: only its accepted login may make it.
  const own = name === 'client.set_ai_permission' ? await clientAiCaller(harness.world) : null;
  const body = own === null ? prepared.body : { clientId: own.clientId, enabled: false };
  // Who is timing what is an owner or admin's to read (#3660), and the cast's ada is a member.
  const caller = name === 'time.team' ? await teamTimersCaller(harness.world) : own?.caller;
  const before = await fingerprint(harness.world.db.admin);
  const answer = await scannedCall(name, () => harness.asPerson(name, body, 'alpha', caller));
  if (answer.code !== 'ok') return [`${name}: its fixture was refused ${answer.code}`];
  const written = changed(before, await fingerprint(harness.world.db.admin));
  return [
    ...(declaration.kind === 'write' && written.length === 0 && !(name in NO_CHANGE)
      ? [`${name}: its fixture changed no row, so its declaration is unproved`]
      : []),
    ...undeclared(name, written),
    ...(EXACT.has(name)
      ? COMMAND_EFFECTS[name].writes
          .filter(({ kind }) => !written.includes(kind) && !ON_A_PATH[name]?.includes(kind))
          .map(({ kind }) => `${name}: declares ${kind}, which its fixture did not write`)
      : []),
  ];
}

/**
 * Write commands whose fixture changes no row, each with where its write is
 * proved instead. Any other write that changes nothing fails: its declaration
 * would be unproved.
 */
const NO_CHANGE: Readonly<Record<string, string>> = withReferences({
  'session.end':
    'a sign-out writes only its audit event; the browser ends the credential (tests/commands/c23-session-end.test.ts)',
  'notifications.set_channel':
    'in-app is always on and email waits on AW-07b, so nothing is stored yet (tests/commands/inbox-escalation-settings.test.ts)',
  'media.upload_parts':
    'it signs part URLs at the store and writes no row (tests/review/finished-media-parts-are-not-sent-again-after-a-disconnect.test.ts)',
});

const TRASH_PAST_WINDOW = `update records set deleted_at = now() - interval '9 years' where deleted_at is not null`;

describe.skipIf(serverUrl === undefined)('S0-5 gate coverage: the effect metadata, proved', () => {
  beforeAll(async () => {
    harness = await createHarness('s05_effects');
  }, 180_000);

  afterAll(async () => {
    await harness?.close();
  });

  it('S0-5 gate coverage (proved): each command changes only the record kinds it declares, at no narrower scope', async () => {
    const scoped = await clientScoped();
    const tables = new Set((await fingerprint(harness.world.db.admin)).keys());
    const found: string[] = [];
    for (const declaration of COMMAND_SURFACE) {
      // One command at a time: the digest before and after must be this one's alone.
      // eslint-disable-next-line no-await-in-loop
      found.push(...declaredFaults(declaration, tables, scoped), ...(await runFaults(declaration)));
    }
    // The faults as the message: the JSON report keeps only `expected [ Array(1) ] to
    // strictly equal []`, never the item, so a red named no command (22 Dec 2026).
    expect(found, found.join('\n')).toStrictEqual([]);
  }, 300_000);
});
