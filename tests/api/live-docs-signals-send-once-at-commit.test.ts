// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Docs live signals are sent once for each transaction, only at its commit, and a failed one leaves the save standing
//
// #3202: a Docs change is told once for each transaction, at its commit: never
// before it, never for a write rolled back or refused, once for a client's
// removal, and a signal that cannot be sent leaves the save standing.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { createDocsPage, updateDocsPage } from '../../packages/core-records/src/docs/store.ts';
import { addClient } from '../commands/fixture.ts';
import { codeOrApplied } from '../commands/docs-tree.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { clearSignals, topicOf } from './live-publish-world.ts';
import {
  alpha,
  asWriter,
  CANARY,
  closeDocsWorld,
  db,
  docsTopics,
  folder,
  made,
  openDocsWorld,
  page,
  reader,
  run,
  writer,
} from './live-docs-world.ts';

// eslint-disable-next-line max-lines-per-function -- one suite over one hosted database
describe.skipIf(databaseUrlFromEnvironment() === undefined)('Docs live signals at commit', () => {
  beforeAll(async () => {
    await openDocsWorld('live_docs_commit');
  }, 240_000);

  afterAll(closeDocsWorld);

  beforeEach(async () => {
    await clearSignals(db.admin);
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
