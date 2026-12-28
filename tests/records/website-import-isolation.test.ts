// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Website imports refuse foreign and unknown clients alike, archived clients, client people, unprivileged teammates and agents; planted content never crosses business, client or person boundaries or enters receipts and logs.
/* eslint-disable max-lines-per-function -- one suite shares the client world */

import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { consoleLine } from '../support/console-text.ts';
import { serverUrl } from '../acceptance/world.ts';
import { as, harness, outcome, tiaToken, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { clientPerson, voiceDelegation } from './brand-voice-world.ts';
import {
  bravoOwnerCopies,
  exportFile,
  importAsAgent,
  importFile,
  importKept,
  importSpace,
  importStored,
  removeExports,
} from './brand-voice-import-world.ts';
import {
  PHONE,
  questionnaireOf,
  websiteGet,
  websiteSection,
  websiteSpace,
} from './website-import-world.ts';

useClientsWorld();
afterEach(removeExports);
const OK = { status: 200, code: 'ok' };

describe.skipIf(serverUrl === undefined)('website import isolation', () => {
  it('foreign and unknown clients have the same refusal while the rest of the file imports', async () => {
    await bravoOwnerCopies();
    const own = await freshClient('Website Own');
    const foreign = await freshClient('Website Foreign', harness.world.bea.token, 'bravo');
    const archived = await freshClient('Website Archived');
    await as('/client/archive', { operationId: randomUUID(), clientId: archived.id });
    const nothing = randomUUID();
    const imported = await importFile(
      exportFile([
        websiteSpace(foreign.id),
        websiteSpace(nothing),
        websiteSpace(archived.id),
        websiteSpace(own.id),
      ]),
      true,
    );
    expect(imported.exit).toBe(1);
    expect(imported.receipt).toMatchObject({
      sections: {
        skipped: [
          { clientId: foreign.id, code: 'NOT_FOUND' },
          { clientId: nothing, code: 'NOT_FOUND' },
          { clientId: archived.id, code: 'CLIENT_ARCHIVED' },
        ],
        copied: [{ clientId: own.id }],
      },
    });
    const fromOther = await importSpace(
      { clientId: foreign.id, spaceCode: 'foreign', website: websiteSection() },
      { apply: true },
    );
    const absent = await importSpace(
      { clientId: nothing, spaceCode: 'foreign', website: websiteSection() },
      { apply: true },
    );
    expect(fromOther.text.replaceAll(foreign.id, 'ID')).toBe(absent.text.replaceAll(nothing, 'ID'));
    expect(
      questionnaireOf(await websiteGet(foreign.id, harness.world.bea.token, 'bravo'))['answers'],
    ).toEqual({});
    expect(questionnaireOf(await websiteGet(archived.id))['answers']).toEqual({});
    expect(questionnaireOf(await websiteGet(own.id))['answers']).toEqual(websiteSection().answers);
  });

  it('a teammate, client person and delegated agent cannot copy onto their own or another client', async () => {
    const own = await freshClient('Website Person One');
    const other = await freshClient('Website Person Two');
    const person = await clientPerson(own.id);
    const delegation = await voiceDelegation(own.id, 'website_copy', ['read', 'write']);
    const before = await importStored();
    for (const clientId of [own.id, other.id]) {
      const body = { clientId, spaceCode: 'person', website: websiteSection() };
      for (const token of [person.token, tiaToken]) {
        // oxlint-disable-next-line no-await-in-loop -- each caller and target is an authority boundary
        expect(outcome(await importSpace(body, { apply: true, token }))).toEqual({
          status: 403,
          code: 'SCOPE_NOT_GRANTED',
        });
      }
      // oxlint-disable-next-line no-await-in-loop -- the delegated route uses the same boundary
      expect(outcome(await importAsAgent({ ...body, apply: true }, delegation))).toEqual({
        status: 403,
        code: 'DELEGATION_EXCLUDES_OPERATION',
      });
    }
    expect(await importStored()).toEqual(before);
  });

  it('planted content stays in its own client read and never enters receipts, refusals, audit or logs', async () => {
    const marker = `CANARY-website-${randomUUID()}`;
    const own = await freshClient('Website Marker One');
    const other = await freshClient('Website Marker Two');
    const foreign = await freshClient('Website Marker Foreign', harness.world.bea.token, 'bravo');
    const person = await clientPerson(other.id);
    const logs: string[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...parts) => {
        logs.push(consoleLine(...parts));
      }),
    );
    const output: unknown[] = [];
    try {
      output.push(await importFile(exportFile([websiteSpace(own.id, marker)]), true));
      for (const website of [
        { ...websiteSection(marker), answers: { [marker]: websiteSection(marker).answers[PHONE] } },
        { ...websiteSection(marker), version: marker },
        { ...websiteSection(marker), submission: { submittedAt: marker, answers: {} } },
      ]) {
        output.push(
          // oxlint-disable-next-line no-await-in-loop -- malformed content must never echo back
          (await importSpace({ clientId: other.id, spaceCode: 'marker', website }, { apply: true }))
            .body,
        );
      }
      const acrossClient = await websiteGet(own.id, person.token);
      const acrossBusiness = await websiteGet(own.id, harness.world.bea.token, 'bravo');
      expect(acrossClient.status).toBeGreaterThanOrEqual(400);
      expect(acrossBusiness.status).toBeGreaterThanOrEqual(400);
      output.push(
        acrossClient.body,
        acrossBusiness.body,
        await importKept(),
        (await websiteGet(other.id)).body,
        (await websiteGet(foreign.id, harness.world.bea.token, 'bravo')).body,
      );
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(JSON.stringify(output).includes(marker)).toBe(false);
    expect(logs.join('\n').includes(marker)).toBe(false);
    const read = await websiteGet(own.id);
    expect(outcome(read)).toEqual(OK);
    expect(JSON.stringify(read.body).includes(marker)).toBe(true);
  });
});
