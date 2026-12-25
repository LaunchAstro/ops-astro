// SPDX-License-Identifier: AGPL-3.0-only
//
// #3202: a committed Docs change tells the business's Docs readers, once for
// each transaction, and nobody else. Each case runs the whole path a page
// takes: the real command, the signal the database stored, the token the API
// mints for that person, and the receive policy asked with that token's own
// claims. Who may read Docs decides who hears of them: by business, by client
// and by person. The signal carries no folder, title, words or client name.
// Every name is made up.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mintLiveToken } from '../../apps/api/live-realtime.ts';
import type { LiveMinting } from '../../apps/api/live-realtime-settings.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import type { BusinessId, TenantQuery } from '../../packages/core-records/src/index.ts';
import { revokeGrant } from '../../packages/core-records/src/authority/grants.ts';
import { createDocsPage, updateDocsPage } from '../../packages/core-records/src/docs/store.ts';
import {
  addClient,
  enrol,
  grantTo,
  installSpine,
  shareWithClient,
  WHOLE_BUSINESS,
  type Member,
} from '../commands/fixture.ts';
import { codeOrApplied, detailOf } from '../commands/docs-tree.ts';
import { insertBusiness } from '../identity/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createRealtimeDatabase, type RealtimeDatabase } from '../support/realtime-database.ts';
import {
  clearSignals,
  insertRecord,
  mayReceive,
  signals,
  topicOf,
  TOPIC_SHAPE,
  type Signal,
} from './live-publish-world.ts';
import { LIVE_KEY_ID, liveKey, opened, PUBLISHABLE_KEY, REALTIME_URL } from './live-token-world.ts';

const CANARY = `canary-${randomUUID()}`;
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

let db: RealtimeDatabase;
let alpha: BusinessId;
let bravo: BusinessId;
let writer: Member;
let reader: Member;
/** Reads and writes every task of the business, and holds nothing on Docs. */
let taskOnly: Member;
/** Holds `docs:read` and `docs:write` at one client alone. */
let oneClient: Member;
/** A client's own login, standing on one shared task. */
let outside: Member;
/** The other business's Docs reader and writer. */
let foreign: Member;
let clientId: string;

const run = async (business: BusinessId, member: Member, body: Record<string, unknown>) =>
  await executeCommand(db.app, business, member.presented, 'api', {
    operationId: randomUUID(),
    ...body,
  } as never);
const made = async (
  business: BusinessId,
  member: Member,
  body: Record<string, unknown>,
  field: string,
) => String(detailOf(await run(business, member, body))[field]);
const folder = async (business: BusinessId = alpha, member: Member = writer) =>
  await made(
    business,
    member,
    { command: 'docs.create_folder', name: `${CANARY} ${randomUUID().slice(0, 8)}` },
    'folderId',
  );
const page = async (folderId: string, business: BusinessId = alpha, member: Member = writer) =>
  await made(
    business,
    member,
    { command: 'docs.create_page', folderId, title: CANARY, body: `body ${CANARY}` },
    'pageId',
  );
const docsSignals = async (): Promise<Signal[]> =>
  (await signals(db.admin)).filter((signal) => signal.topic.endsWith(':docs'));
const docsTopics = async () => (await docsSignals()).map((signal) => signal.topic);

/** The token `member` is minted for the Docs page's topic, or undefined when it is refused. */
async function claimsOf(business: BusinessId, member: Member) {
  const answer = await mintLiveToken(db.app, { minting }, business, member.presented, {
    topics: ['docs'],
  });
  return isCommandRefusal(answer) ? undefined : opened(answer.token, key.publicJwk).claims;
}

/** Whether `member`, signed in to `business`, hears `topic` with the token the API gives them. */
async function hears(business: BusinessId, member: Member, topic: string): Promise<boolean> {
  const claims = await claimsOf(business, member);
  return claims !== undefined && (await mayReceive(db.admin, topic, claims));
}

const asWriter = (tx: TenantQuery) =>
  [tx, { actorId: writer.actorId, subjects: [{ kind: 'person', id: writer.personId }] }] as const;

// eslint-disable-next-line max-lines-per-function -- one suite over one hosted database
describe.skipIf(databaseUrlFromEnvironment() === undefined)('Docs live signals', () => {
  beforeAll(async () => {
    db = await createRealtimeDatabase('live_docs');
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
  }, 240_000);

  afterAll(async () => {
    await db?.drop();
  });

  beforeEach(async () => {
    await clearSignals(db.admin);
  });

  it('each folder and page change tells its business once, and the second reader then reads it', async () => {
    const from = await folder();
    expect(await docsTopics()).toEqual([topicOf(alpha, 'docs')]);
    const to = await folder();
    const pageId = await page(from);
    for (const body of [
      { command: 'docs.rename_folder', folderId: from, name: `${CANARY} renamed` },
      { command: 'docs.move_folder', folderId: from, parentId: to },
      { command: 'docs.update_page', pageId, expectedVersion: 1, folderId: to },
      { command: 'docs.update_page', pageId, expectedVersion: 2, body: 'Second words' },
    ]) {
      // eslint-disable-next-line no-await-in-loop -- each change judged on its own
      await clearSignals(db.admin);
      // eslint-disable-next-line no-await-in-loop -- one after another, as a person makes them
      expect(codeOrApplied(await run(alpha, writer, body)), body.command).toBe('applied');
      // eslint-disable-next-line no-await-in-loop -- each change judged on its own
      expect(await docsTopics(), body.command).toEqual([topicOf(alpha, 'docs')]);
    }
    expect(await hears(alpha, reader, topicOf(alpha, 'docs'))).toBe(true);
    const seen = await executeRead(db.app, alpha, reader.presented, { read: 'docs.page', pageId });
    expect(seen).toMatchObject({
      document: { id: pageId, folderId: to, version: 3, body: 'Second words' },
    });
  });

  it('the signal names the business alone: no folder, page, title, words, client or writer', async () => {
    const pageId = await page(await folder());
    const clientFolder = { command: 'docs.create_folder', clientId };
    const folderId = await made(alpha, writer, clientFolder, 'folderId');
    await page(folderId);
    const sent = await docsSignals();
    expect(sent).toHaveLength(4);
    for (const signal of sent) {
      expect(signal.topic).toMatch(TOPIC_SHAPE);
      expect(signal.event).toBe('changed');
      expect(Object.keys(signal.payload).toSorted()).toEqual(['id', 'r']);
      const text = JSON.stringify(signal);
      for (const hidden of [CANARY, pageId, folderId, clientId, writer.personId, writer.actorId]) {
        expect(text).not.toContain(hidden);
      }
    }
    // Opening the client's folder again makes nothing, so it says nothing.
    await clearSignals(db.admin);
    expect(await made(alpha, writer, clientFolder, 'folderId')).toBe(folderId);
    expect(await docsTopics()).toEqual([]);
  });

  it('by business: a change in one is never signalled to the other, nor heard by its Docs reader', async () => {
    await page(await folder(bravo, foreign), bravo, foreign);
    expect(new Set(await docsTopics())).toEqual(new Set([topicOf(bravo, 'docs')]));
    expect(await hears(bravo, foreign, topicOf(bravo, 'docs'))).toBe(true);
    expect(await hears(bravo, foreign, topicOf(alpha, 'docs'))).toBe(false);
    expect(await hears(alpha, reader, topicOf(bravo, 'docs'))).toBe(false);
    // Signed in to the other business's address, neither is anyone there.
    expect(await claimsOf(alpha, foreign)).toBeUndefined();
    expect(await claimsOf(bravo, reader)).toBeUndefined();
  });

  it("by client: Docs access at one client, or that client's own login, hears nothing", async () => {
    const opening = { command: 'docs.create_folder', clientId };
    await page(await made(alpha, writer, opening, 'folderId'));
    expect(await docsTopics()).toContain(topicOf(alpha, 'docs'));
    for (const person of [oneClient, outside]) {
      // eslint-disable-next-line no-await-in-loop -- each person judged on their own
      expect(await claimsOf(alpha, person)).toBeUndefined();
      // eslint-disable-next-line no-await-in-loop -- each person judged on their own
      const tree = await executeRead(db.app, alpha, person.presented, { read: 'docs.tree' });
      expect(isCommandRefusal(tree)).toBe(true);
      expect(JSON.stringify(tree)).not.toContain(CANARY);
    }
    // No narrower Docs topic is sent for the client either.
    const topics = (await signals(db.admin)).map((signal) => signal.topic);
    expect(topics.filter((topic) => topic.includes(clientId))).toEqual([]);
  });

  it('by person: no Docs grant hears nothing, and a revoked reader is refused the next token', async () => {
    await page(await folder());
    expect(await claimsOf(alpha, taskOnly)).toBeUndefined();
    const leaving = await enrol(db.app, alpha, 'leaving');
    const grant = await db.app.withBusiness(
      alpha,
      async (tx) => await grantTo(tx, leaving, 'read', WHOLE_BUSINESS, false, 'docs'),
    );
    expect(await hears(alpha, leaving, topicOf(alpha, 'docs'))).toBe(true);
    await clearSignals(db.admin);
    await db.app.withBusiness(alpha, async (tx) => {
      await revokeGrant(tx, grant);
    });
    // The signal that their access moved is sent, and their next token is refused.
    expect(await signals(db.admin)).toContainEqual(
      expect.objectContaining({
        topic: topicOf(alpha, 'person', leaving.personId),
        event: 'access',
      }),
    );
    expect(await claimsOf(alpha, leaving)).toBeUndefined();
  });

  it('several writes in one transaction tell once, and only at its commit', async () => {
    const folderId = await folder();
    await clearSignals(db.admin);
    await db.app.withBusiness(alpha, async (tx) => {
      const input = { folderId, title: CANARY, body: 'one' };
      const first = await createDocsPage(...asWriter(tx), input);
      await createDocsPage(...asWriter(tx), input);
      if (first.kind !== 'created') throw new Error(first.kind);
      const next = { pageId: first.pageId, expectedVersion: 1, title: undefined, body: 'two' };
      expect(await updateDocsPage(...asWriter(tx), next)).toMatchObject({ kind: 'updated' });
      expect(await docsTopics()).toEqual([]);
    });
    expect(await docsTopics()).toEqual([topicOf(alpha, 'docs')]);
  });

  it('a rolled-back write and a refused stale save tell nobody', async () => {
    const folderId = await folder();
    const pageId = await page(folderId);
    await clearSignals(db.admin);
    await expect(
      db.app.withBusiness(alpha, async (tx) => {
        await createDocsPage(...asWriter(tx), { folderId, title: CANARY, body: '' });
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    const stale = { command: 'docs.update_page', pageId, expectedVersion: 9, body: 'late' };
    expect(codeOrApplied(await run(alpha, writer, stale))).toBe('VERSION_STALE');
    expect(await docsTopics()).toEqual([]);
  });

  it("a client's removal takes its folder and pages, and tells the readers once", async () => {
    const going = randomUUID();
    await addClient(db.app, alpha, going, writer);
    const opening = { command: 'docs.create_folder', clientId: going };
    const folderId = await made(alpha, writer, opening, 'folderId');
    await page(folderId);
    await page(folderId);
    await clearSignals(db.admin);
    await db.admin.execute('delete from public.clients where business_id = $1 and id = $2', [
      alpha,
      going,
    ]);
    expect(await docsTopics()).toEqual([topicOf(alpha, 'docs')]);
  });

  it('a signal that fails to send leaves the save standing, and the next save is told', async () => {
    const pageId = await page(await folder());
    const save = async (expectedVersion: number, body: string) =>
      codeOrApplied(
        await run(alpha, writer, { command: 'docs.update_page', pageId, expectedVersion, body }),
      );
    const seen = async () =>
      await executeRead(db.app, alpha, reader.presented, { read: 'docs.page', pageId });
    await clearSignals(db.admin);
    // Realtime cannot store a Docs message: `realtime.send` meets a real failed insert.
    await db.admin.execute(
      `alter table realtime.messages
         add constraint no_docs_signal check (topic not like '%:docs')`,
    );
    try {
      expect(await save(1, 'Kept words')).toBe('applied');
      expect(await docsTopics()).toEqual([]);
      expect(await seen()).toMatchObject({ document: { version: 2, body: 'Kept words' } });
    } finally {
      await db.admin.execute('alter table realtime.messages drop constraint no_docs_signal');
    }
    expect(await save(2, 'Later words')).toBe('applied');
    expect(await docsTopics()).toEqual([topicOf(alpha, 'docs')]);
    expect(await seen()).toMatchObject({ document: { version: 3, body: 'Later words' } });
  });
});
