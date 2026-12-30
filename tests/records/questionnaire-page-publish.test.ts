// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// A voice pack's Docs page, edited by the team, published as the client's next round (#4234), a
// security proof: what was seen is what is published, the client is the page's own, and only a
// person with `questionnaire:manage` there publishes it. An open request stays open, a finished pack
// stays finished, and older rounds and their grades stay as they were. All made up.

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { gradeAll } from '../acceptance/voice-pack-seed.ts';
import { agentPath, bearer, call, serverUrl } from '../acceptance/world.ts';
import {
  as,
  harness,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { grantManageAtClient } from './brand-voice-upgrade-world.ts';
import {
  GUIDE,
  bodyOf,
  conflict,
  edit,
  packOf,
  pageOf,
  paged,
  preview,
  publishPage,
  type Paged,
} from './questionnaire-page-publish-world.ts';
import { OK, grantDocs, packCount, packsStored } from './questionnaire-pack-world.ts';
import { act, grade, onRound, publishRound, reviewsStored } from './questionnaire-review-world.ts';

useClientsWorld();

const DENIED = { status: 403, code: 'SCOPE_NOT_GRANTED' };

/** One Docs command sent by the owner, and what it answers. */
const docsSent = async (name: string, body: Readonly<Record<string, unknown>>) => {
  const answer = await as(`/docs/${name}`, { operationId: randomUUID(), ...body });
  expect(outcome(answer), name).toEqual(OK);
  return answer.body['detail'] as Readonly<Record<string, string>>;
};

describe.skipIf(serverUrl === undefined)('a voice pack’s edited page published', () => {
  it('shows what changed, becomes the next round, and leaves the older one and its grades', async () => {
    const client = await paged('Page Published');
    expect(outcome(await grade(client))).toEqual(OK);
    const [before, reviews] = [await packOf(client), await reviewsStored()];
    expect((await preview(client.pageId)).body).toMatchObject({
      packId: client.packId,
      round: 1,
      changes: [],
    });
    expect(outcome(await publishPage(client.pageId, 1))).toEqual(
      conflict('VOICE_PACK_PAGE_UNCHANGED'),
    );

    await edit(client.pageId, 1, GUIDE, 'Edited by the team');
    expect(await packOf(client)).toEqual(before);
    const seen = await preview(client.pageId);
    expect(seen.body).toMatchObject({ clientId: client.clientId, version: 2, round: 1 });
    expect(seen.body['changes']).toEqual([
      {
        part: 'guide',
        title: 'Brand and voice guide',
        before: GUIDE,
        after: 'Edited by the team',
      },
    ]);

    const done = await publishPage(client.pageId);
    expect(outcome(done)).toEqual(OK);
    expect(done.text).not.toContain('Edited by the team');
    const next = onRound(client, done);
    const pack = await packOf(client);
    expect(pack).toMatchObject({ packId: next.packId, round: 1, samples: before['samples'] });
    expect(pack['parts']).toEqual({
      ...(before['parts'] as object),
      guide: '# Brand and voice guide\n\nEdited by the team\n',
    });
    expect(await reviewsStored()).toBe(reviews);
    expect(await pageOf(next.packId)).toBe((done.body['detail'] as { pageId: string }).pageId);
    expect(await bodyOf(client.pageId)).toContain('Edited by the team');

    const audited = await harness.world.db.admin.execute<Record<string, unknown>>(
      "select * from public.audit_events where command like 'voice_pack.p%page'",
    );
    expect(audited.length).toBeGreaterThan(0);
    expect(JSON.stringify(audited)).not.toContain('Edited by the team');
  });

  it('refuses a page saved, or a round published, since it was read, and writes nothing', async () => {
    const client = await paged('Page Stale');
    await edit(client.pageId, 1, GUIDE, 'First');
    await edit(client.pageId, 2, 'First', 'Second');
    const before = await packsStored();
    const stale = await publishPage(client.pageId, 2);
    expect([outcome(stale), stale.body['names']]).toEqual([
      conflict('VERSION_STALE'),
      ['expectedVersion'],
    ]);
    expect(await packsStored()).toBe(before);
    expect(outcome(await publishPage(client.pageId, 3))).toEqual(OK);
    await edit(client.pageId, 3, 'Second', 'Third');
    const overtaken = await publishPage(client.pageId, 4, { packId: client.packId });
    expect([outcome(overtaken), overtaken.body['names']]).toEqual([
      conflict('VERSION_STALE'),
      ['packId'],
    ]);
    expect(await packCount(client.clientId)).toBe(2);
  });

  it('refuses a page read beside one release’s first pack once the next release’s first pack is there', async () => {
    const client = await paged('Page Two Releases');
    await edit(client.pageId, 1, GUIDE, 'Read beside the first');
    const seen = (await preview(client.pageId)).body;
    expect(seen).toMatchObject({ round: 1, version: 2 });
    await harness.world.db.admin.execute(
      `insert into public.brand_voice_packs
         (business_id, client_id, questionnaire_version, round, submission_id, fingerprint, parts,
          samples, published_by_actor_id, operation_id)
       select business_id, client_id, 'voice-2026-12-01-v6', 0, submission_id, fingerprint, parts,
              samples, published_by_actor_id, 'next-release'
         from public.brand_voice_packs where id = $1`,
      [client.packId],
    );
    // The number of the round it would become is the same; the pack it was read beside is not.
    const again = (await preview(client.pageId)).body;
    expect(again['round']).toBe(seen['round']);
    expect(again['packId']).not.toBe(seen['packId']);
    const before = await packsStored();
    const overtaken = await publishPage(client.pageId, 2, { packId: String(seen['packId']) });
    expect([outcome(overtaken), overtaken.body['names']]).toEqual([
      conflict('VERSION_STALE'),
      ['packId'],
    ]);
    expect(await packsStored()).toBe(before);
  });

  it('refuses wrong headings by the part, quoting nothing, in the preview and the publish', async () => {
    const client = await paged('Page Headings');
    await edit(client.pageId, 1, '## Tone and personality', '## CANARY-heading');
    const before = await packsStored();
    for (const refused of [await preview(client.pageId), await publishPage(client.pageId)]) {
      expect(outcome(refused)).toEqual(conflict('VOICE_PACK_PAGE_SHAPE'));
      expect(refused.body['names']).toEqual(['tone']);
      expect(refused.text).not.toContain('CANARY');
    }
    expect(await packsStored()).toBe(before);
  });

  it('refuses a page moved out of its client’s folder, and a copy of it, for anybody', async () => {
    const client = await paged('Page Moved');
    await edit(client.pageId, 1, GUIDE, 'Edited');
    const { folderId: own } = await docsSent('create_folder', { clientId: client.clientId });
    const { folderId: outside } = await docsSent('create_folder', { name: `Out ${randomUUID()}` });
    const { folderId: under } = await docsSent('create_folder', { name: 'Voice', parentId: own });
    const copy = await docsSent('create_page', {
      folderId: own,
      title: 'Brand voice pack, round 0',
      body: await bodyOf(client.pageId),
    });
    const before = await packsStored();
    await docsSent('update_page', { pageId: client.pageId, expectedVersion: 2, folderId: outside });
    expect(outcome(await publishPage(client.pageId, 3))).toEqual(conflict('VOICE_PACK_PAGE_MOVED'));
    for (const copied of [
      await publishPage(copy['pageId'] ?? '', 1),
      await preview(copy['pageId'] ?? ''),
    ])
      expect(outcome(copied)).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect(await packsStored()).toBe(before);
    await docsSent('update_page', { pageId: client.pageId, expectedVersion: 3, folderId: under });
    expect(outcome(await publishPage(client.pageId, 4))).toEqual(OK);
  });

  it('leaves the client’s request open and uncounted, and nothing follows a finish', async () => {
    const client = await paged('Page And Request');
    await gradeAll(harness.world, client.packId);
    expect(outcome(await act('voice_review/request_refinement', client))).toEqual(OK);
    await edit(client.pageId, 1, GUIDE, 'Ours');
    const ours = onRound(client, await publishPage(client.pageId));
    const { clientId, person } = client;
    const read = await as('/voice_pack/get', { clientId }, person.token);
    expect(read.body).toMatchObject({ standing: 'ready_for_review', refinementsLeft: 2 });
    await gradeAll(harness.world, ours.packId);
    expect(outcome(await act('voice_review/request_refinement', ours))).toEqual(
      conflict('VOICE_REVIEW_REQUESTED'),
    );
    const theirs = onRound(client, await publishRound(client, 2));
    await gradeAll(harness.world, theirs.packId);
    expect(outcome(await act('voice_review/finish', theirs))).toEqual(OK);
    const page = await pageOf(theirs.packId);
    await edit(page, 1, GUIDE, 'Too late');
    const before = await packsStored();
    expect((await preview(page)).body).toMatchObject({ finished: true });
    expect(outcome(await publishPage(page))).toEqual(conflict('VOICE_PACK_FINISHED'));
    expect(await packsStored()).toBe(before);
  });
});

describe.skipIf(serverUrl === undefined)('voice-pack page isolation', () => {
  let a: Paged;
  let a2: Paged;
  let b: Paged;

  beforeAll(async () => {
    if (serverUrl === undefined) return;
    await grantManageAtClient(harness.world.bea, undefined, 'bravo');
    await grantDocs(harness.world.bea, 'bravo');
    a = await paged('Page Iso One');
    a2 = await paged('Page Iso Two');
    b = await paged('Page Iso Bravo', 'bravo');
    await grantManageAtClient(tia, a.clientId);
    await grantDocs(harness.world.mia);
    await grantDocs(harness.world.mia, 'alpha', 'read');
    await edit(a.pageId, 1, GUIDE, 'Edited');
    await edit(a2.pageId, 1, GUIDE, 'Edited');
  }, 180_000);

  it('a teammate who may edit Docs, a client login and an agent neither read nor publish it', async () => {
    const before = await packsStored();
    for (const token of [harness.world.mia.token, a.person.token])
      for (const refused of [
        // oxlint-disable-next-line no-await-in-loop -- one caller after another
        await publishPage(a.pageId, 2, { token }),
        // oxlint-disable-next-line no-await-in-loop -- one caller after another
        await preview(a.pageId, token),
      ])
        expect(outcome(refused)).toEqual(DENIED);
    for (const name of ['publish_page', 'page']) {
      // oxlint-disable-next-line no-await-in-loop -- one operation after another
      const agent = await call(
        harness.world.api,
        agentPath('alpha', `/voice_pack/${name}`),
        { operationId: randomUUID(), pageId: a.pageId, expectedVersion: 2, packId: a.packId },
        bearer(harness.world.agent.token),
      );
      expect(outcome(agent), name).toEqual({ status: 403, code: 'DELEGATION_EXCLUDES_OPERATION' });
    }
    expect(await packsStored()).toBe(before);
  });

  it('a page out of the caller’s reach is answered exactly as an id naming nothing', async () => {
    const before = await packsStored();
    const { ada } = harness.world;
    for (const [token, pageId] of [
      [tiaToken, a2.pageId],
      [tiaToken, b.pageId],
      [ada.token, b.pageId],
    ] as const)
      for (const send of [
        async (id: string) => await publishPage(id, 2, { token }),
        async (id: string) => await preview(id, token),
      ]) {
        const fake = randomUUID();
        // oxlint-disable-next-line no-await-in-loop -- one crossing after another
        const [foreign, nothing] = [await send(pageId), await send(fake)];
        expect(foreign.status).toBeGreaterThanOrEqual(400);
        expect(foreign.text.replaceAll(pageId, 'ID')).toBe(nothing.text.replaceAll(fake, 'ID'));
      }
    expect(await packsStored()).toBe(before);
  });

  it('publishing asks docs:write too, and with it reaches the one client', async () => {
    const without = await publishPage(a.pageId, 2, { token: tiaToken });
    expect(outcome(without)).toEqual(DENIED);
    expect(await packCount(a.clientId)).toBe(1);
    await grantDocs(tia);
    expect(outcome(await publishPage(a.pageId, 2, { token: tiaToken }))).toEqual(OK);
    expect([await packCount(a.clientId), await packCount(a2.clientId)]).toEqual([2, 1]);
  });
});
