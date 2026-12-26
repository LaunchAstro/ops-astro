// SPDX-License-Identifier: AGPL-3.0-only
//
// #3202: two made-up businesses with Docs readers of every kind, for the two
// files on the Docs signals. Each case runs the whole path a page takes: the
// real command, the signal the database stored, the token the API mints for that
// person, and the receive policy asked with that token's own claims.
import { randomUUID } from 'node:crypto';
import { mintLiveToken } from '../../apps/api/live-realtime.ts';
import type { LiveMinting } from '../../apps/api/live-realtime-settings.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import type { BusinessId, TenantQuery } from '../../packages/core-records/src/index.ts';
import type { DocsWriter } from '../../packages/core-records/src/docs/store.ts';
import {
  addClient,
  enrol,
  grantTo,
  installSpine,
  shareWithClient,
  WHOLE_BUSINESS,
  type Member,
} from '../commands/fixture.ts';
import { detailOf } from '../commands/docs-tree.ts';
import { insertBusiness } from '../identity/fixture.ts';
import { createRealtimeDatabase, type RealtimeDatabase } from '../support/realtime-database.ts';
import { insertRecord, mayReceive, signals, type Signal } from './live-publish-world.ts';
import { LIVE_KEY_ID, liveKey, opened, PUBLISHABLE_KEY, REALTIME_URL } from './live-token-world.ts';

export const CANARY: string = `canary-${randomUUID()}`;
const key = liveKey();
const minting: LiveMinting = {
  key: {
    ...(JSON.parse(key.setting) as Record<string, string>),
    kid: LIVE_KEY_ID,
    alg: 'ES256',
  },
  url: REALTIME_URL,
  apiKey: PUBLISHABLE_KEY,
};

export let db: RealtimeDatabase;
export let alpha: BusinessId;
export let bravo: BusinessId;
export let writer: Member;
export let reader: Member;
/** Reads and writes every task of the business, and holds nothing on Docs. */
export let taskOnly: Member;
/** Holds `docs:read` and `docs:write` at one client alone. */
export let oneClient: Member;
/** A client's own login, standing on one shared task. */
export let outside: Member;
/** The other business's Docs reader and writer. */
export let foreign: Member;
export let clientId: string;

export const run = async (
  business: BusinessId,
  member: Member,
  body: Record<string, unknown>,
): Promise<CommandResult> =>
  await executeCommand(db.app, business, member.presented, 'api', {
    operationId: randomUUID(),
    ...body,
  } as never);
export const made = async (
  business: BusinessId,
  member: Member,
  body: Record<string, unknown>,
  field: string,
): Promise<string> => String(detailOf(await run(business, member, body))[field]);
export const folder = async (
  business: BusinessId = alpha,
  member: Member = writer,
): Promise<string> =>
  await made(
    business,
    member,
    { command: 'docs.create_folder', name: `${CANARY} ${randomUUID().slice(0, 8)}` },
    'folderId',
  );
export const page = async (
  folderId: string,
  business: BusinessId = alpha,
  member: Member = writer,
): Promise<string> =>
  await made(
    business,
    member,
    { command: 'docs.create_page', folderId, title: CANARY, body: `body ${CANARY}` },
    'pageId',
  );
export const docsSignals = async (): Promise<Signal[]> =>
  (await signals(db.admin)).filter((signal) => signal.topic.endsWith(':docs'));
export const docsTopics = async (): Promise<string[]> =>
  (await docsSignals()).map((signal) => signal.topic);

/** The token `member` is minted for the Docs page's topic, or undefined when it is refused. */
export async function claimsOf(
  business: BusinessId,
  member: Member,
): Promise<ReturnType<typeof opened>['claims'] | undefined> {
  const answer = await mintLiveToken(db.app, { minting }, business, member.presented, {
    topics: ['docs'],
  });
  return isCommandRefusal(answer) ? undefined : opened(answer.token, key.publicJwk).claims;
}

/** Whether `member`, signed in to `business`, hears `topic` with the token the API gives them. */
export async function hears(business: BusinessId, member: Member, topic: string): Promise<boolean> {
  const claims = await claimsOf(business, member);
  return claims !== undefined && (await mayReceive(db.admin, topic, claims));
}

export const asWriter = (tx: TenantQuery): readonly [TenantQuery, DocsWriter] => [
  tx,
  { actorId: writer.actorId, subjects: [{ kind: 'person', id: writer.personId }] },
];

export async function openDocsWorld(name: string): Promise<void> {
  db = await createRealtimeDatabase(name);
  alpha = (await insertBusiness(db.app, 'alpha')) as BusinessId;
  bravo = (await insertBusiness(db.app, 'bravo')) as BusinessId;
  const { taskTypeId } = await installSpine(db.app, alpha);
  await installSpine(db.app, bravo);
  writer = await enrol(db.app, alpha, 'writer');
  reader = await enrol(db.app, alpha, 'reader');
  taskOnly = await enrol(db.app, alpha, 'task-only');
  oneClient = await enrol(db.app, alpha, 'one-client');
  foreign = await enrol(db.app, bravo, 'foreign');
  clientId = randomUUID();
  await addClient(db.app, alpha, clientId, writer);
  const task = await db.app.withBusiness(alpha, async (tx) => {
    await grantTo(tx, writer, 'read', WHOLE_BUSINESS, false, 'docs');
    await grantTo(tx, writer, 'write', WHOLE_BUSINESS, false, 'docs');
    await grantTo(tx, reader, 'read', WHOLE_BUSINESS, false, 'docs');
    await grantTo(tx, taskOnly, 'read');
    await grantTo(tx, taskOnly, 'write');
    await grantTo(tx, taskOnly, 'share');
    const atClient = { kind: 'party', id: clientId } as const;
    await grantTo(tx, oneClient, 'read', atClient, false, 'docs');
    await grantTo(tx, oneClient, 'write', atClient, false, 'docs');
    return await insertRecord(tx, taskTypeId, { title: 'made-up task' }, { client: clientId });
  });
  outside = await shareWithClient(db.app, alpha, taskOnly, task);
  await db.app.withBusiness(bravo, async (tx) => {
    await grantTo(tx, foreign, 'read', WHOLE_BUSINESS, false, 'docs');
    await grantTo(tx, foreign, 'write', WHOLE_BUSINESS, false, 'docs');
  });
}

export async function closeDocsWorld(): Promise<void> {
  await db?.drop();
}
