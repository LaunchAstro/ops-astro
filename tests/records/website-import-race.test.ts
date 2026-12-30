// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite shares the client world */

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { saveWebsiteAnswer } from '../../packages/core-records/src/voice/website-store.ts';
import { pathOf } from '../../packages/core-wire/src/surface.ts';
import { meetAtLock } from '../support/at-once.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { bearer, call, personPath, rebuildApi, serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { said } from './brand-voice-world.ts';
import { bravoOwnerCopies, importSpace } from './brand-voice-import-world.ts';
import {
  PHONE,
  questionnaireOf,
  websiteCounts,
  websiteGet,
  websiteSection,
} from './website-import-world.ts';

useClientsWorld();
const OK = { status: 200, code: 'ok' };
const body = (clientId: string) => ({ clientId, spaceCode: 'race', website: websiteSection() });

describe.skipIf(serverUrl === undefined)('website imports under concurrent writes', () => {
  it('first imports in two businesses install and read only their own website records', async () => {
    await bravoOwnerCopies();
    const one = await freshClient('Website Alpha Installation');
    const two = await freshClient('Website Bravo Installation', harness.world.bea.token, 'bravo');
    // The businesses share no lock, so each import is held at its own client, on a server with a
    // connection of its own, and both are let go only once both stand there.
    const { world } = harness;
    const imports = [
      { key: 'alpha', business: world.alpha, client: one.id, token: world.ada.token },
      { key: 'bravo', business: world.bravo, client: two.id, token: world.bea.token },
    ] as const;
    const servers = imports.map(() => rebuildApi(world));
    const held = await Promise.all(
      imports.map(
        async ({ business, client }) =>
          await hold(world.db.appUrl, business, async (tx) => {
            await tx.query(
              'select 1 from public.clients where business_id = $1 and id = $2 for update',
              [tx.businessId, client],
            );
          }),
      ),
    );
    const copied = await meetAtLock(
      world.db.admin,
      held,
      'public.clients',
      imports.map(({ key, client, token }, at) => async () => {
        const path = personPath(key, pathOf('questionnaire.import'));
        const sent = { operationId: randomUUID(), ...body(client), apply: true };
        return await call(servers[at]!.api, path, sent, bearer(token));
      }),
    ).finally(async () => {
      await Promise.all(servers.map(async (server) => await server.close()));
    });
    expect(copied.map((result) => outcome(result))).toEqual([OK, OK]);
    expect(await websiteCounts(one.id)).toEqual({ records: 1, submissions: 1 });
    expect(await websiteCounts(two.id)).toEqual({ records: 1, submissions: 1 });
    const types = await harness.world.db.admin.execute<{ n: number }>(
      "select count(*)::int as n from public.record_types where key = 'website_onboarding' and business_id = any($1::uuid[]) group by business_id",
      [[harness.world.alpha, harness.world.bravo]],
    );
    expect(types.map((row) => row.n)).toEqual([1, 1]);
  });

  it('a first client answer held open makes the import wait and its committed answer is never overwritten', async () => {
    const client = await freshClient('Website First Answer Race');
    const value = said('Made-up first answer');
    const holder = await hold(harness.world.db.appUrl, harness.world.alpha, async (tx) => {
      const saved = await saveWebsiteAnswer(tx, {
        clientId: client.id,
        version: websiteSection().version,
        questionCode: PHONE,
        value,
        actorId: String(harness.world.ada.actorId),
        operationId: randomUUID(),
      });
      expect(saved.ok).toBe(true);
    });
    const copying = importSpace(body(client.id), { apply: true });
    try {
      await waitingOn(harness.world.db.admin, 'transactionid', 'public.clients');
      await holder.letGo();
      const copied = await copying;
      expect(outcome(copied)).toEqual(OK);
      expect(copied.body['detail']).toMatchObject({
        website: { answers: 0, submission: false, reason: 'already_answered' },
      });
    } finally {
      await holder.letGo().catch(() => null);
      await copying;
    }
    expect(questionnaireOf(await websiteGet(client.id))['answers']).toEqual({ [PHONE]: value });
    expect(await websiteCounts(client.id)).toEqual({ records: 1, submissions: 0 });
  });

  it('two concurrent copies make one website record and one copied submission', async () => {
    const client = await freshClient('Website Two Copies Race');
    const copied = await Promise.all([
      importSpace(body(client.id), { apply: true }),
      importSpace(body(client.id), { apply: true }),
    ]);
    expect(copied.map((result) => outcome(result))).toEqual([OK, OK]);
    const answers = copied.map(
      (one) =>
        ((one.body['detail'] as Record<string, unknown>)['website'] as { answers: number }).answers,
    );
    expect(answers.toSorted()).toEqual([0, 1]);
    expect(await websiteCounts(client.id)).toEqual({ records: 1, submissions: 1 });
  });
});
