// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Docs live signals reach only that business's Docs readers, by business, client and person and with no content
//
// #3202: a committed Docs change tells the business's Docs readers, and nobody
// else. Who may read Docs decides who hears of them: by business, by client and
// by person. The signal carries no folder, title, words or client name. When it
// is sent, and how often: live-docs-signals-send-once-at-commit.test.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { revokeGrant } from '../../packages/core-records/src/authority/grants.ts';
import { enrol, grantTo, WHOLE_BUSINESS } from '../commands/fixture.ts';
import { codeOrApplied } from '../commands/docs-tree.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { clearSignals, signals, topicOf, TOPIC_SHAPE } from './live-publish-world.ts';
import {
  alpha,
  bravo,
  CANARY,
  claimsOf,
  clientId,
  closeDocsWorld,
  db,
  docsSignals,
  docsTopics,
  folder,
  foreign,
  hears,
  made,
  oneClient,
  openDocsWorld,
  outside,
  page,
  reader,
  run,
  taskOnly,
  writer,
} from './live-docs-world.ts';

// eslint-disable-next-line max-lines-per-function -- one suite over one hosted database
describe.skipIf(databaseUrlFromEnvironment() === undefined)('Docs live signals', () => {
  beforeAll(async () => {
    await openDocsWorld('live_docs');
  }, 240_000);

  afterAll(closeDocsWorld);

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
});
