// SPDX-License-Identifier: AGPL-3.0-only
//
// A voice pack's edited page published (#4234) at the moment it is saved, graded or published again:
// what was seen is what is published, once. Both requests are seen waiting for the one row they
// share, the page's or the client's, before it is let go. All made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { bearer, call, personPath, serverUrl, type World } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { twoAtClientLock, twoAtPageLock } from './questionnaire-pack-at-once.ts';
import { OK, packCount } from './questionnaire-pack-world.ts';
import {
  GUIDE,
  bodyOf,
  conflict,
  edit,
  packOf,
  paged,
  publishPage,
} from './questionnaire-page-publish-world.ts';
import { grade } from './questionnaire-review-world.ts';

useClientsWorld();

describe.skipIf(serverUrl === undefined)('a voice pack’s page published at the same moment', () => {
  it.each([1, 2])(
    'as it is saved: the text seen is published, or nothing is, turn %i',
    async (turn) => {
      const client = await paged(`Page Race Edit ${turn}`);
      await edit(client.pageId, 1, GUIDE, 'Seen');
      const body = (await bodyOf(client.pageId)).replace('Seen', 'Unseen');
      const save = { operationId: randomUUID(), pageId: client.pageId, expectedVersion: 2, body };
      const path = personPath('alpha', '/docs/update_page');
      const [published, saved] = await twoAtPageLock(
        client.pageId,
        async (api) => await publishPage(client.pageId, 2, { api }),
        async (api) => await call(api, path, save, bearer(harness.world.ada.token)),
      );
      expect(outcome(saved)).toEqual(OK);
      expect([OK.code, 'VERSION_STALE']).toContain(published.code);
      const { guide } = (await packOf(client))['parts'] as Readonly<Record<string, string>>;
      expect(guide).not.toContain('Unseen');
      expect(await packCount(client.clientId)).toBe(published.code === OK.code ? 2 : 1);
    },
  );

  it('as it is graded: the grade stands on its own round, or is refused by name', async () => {
    const client = await paged('Page Race Grade');
    await edit(client.pageId, 1, GUIDE, 'Edited');
    const [published, graded] = await twoAtClientLock(
      client.clientId,
      async (api) => await publishPage(client.pageId, 2, { api }),
      async (api) => await grade(client, {}, client.person.token, api),
    );
    expect(outcome(published)).toEqual(OK);
    expect([OK.code, 'VOICE_REVIEW_CLOSED']).toContain(graded.code);
  });

  it('twice at once: one round, the other refused by name', async () => {
    const client = await paged('Page Race Twice');
    await edit(client.pageId, 1, GUIDE, 'Edited');
    const { packId } = client;
    const again = async (api: World['api']) => await publishPage(client.pageId, 2, { packId, api });
    const answers = await twoAtClientLock(client.clientId, again, again);
    const outcomes = answers.map((answer) => outcome(answer));
    expect(outcomes.toSorted((x, y) => x.status - y.status)).toEqual([
      OK,
      conflict('VERSION_STALE'),
    ]);
    expect(await packCount(client.clientId)).toBe(2);
  });
});
