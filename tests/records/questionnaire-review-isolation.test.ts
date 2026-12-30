// SPDX-License-Identifier: AGPL-3.0-only
//
// Voice-review isolation, a security proof (#2740): two businesses, two clients in the first. A
// client's own login reviews its own pack and no other: another client, and another client's pack
// named beside its own id, are answered as ids naming nothing. A teammate is refused though they
// hold `questionnaire:write` there, and so is an agent. Nothing is written and no review shows to
// anyone but its client's login. All made up.

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { agentPath, bearer, call, serverUrl } from '../acceptance/world.ts';
import {
  harness,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { grantManageAtClient } from './brand-voice-upgrade-world.ts';
import { grantAtClient } from './brand-voice-world.ts';
import { OK, grantDocs } from './questionnaire-pack-world.ts';
import {
  feedback,
  grade,
  packedClient,
  reviewOf,
  reviewsStored,
  type PackedClient,
} from './questionnaire-review-world.ts';
import { REVIEW_PROBES } from './questionnaire-review-made-up.ts';

useClientsWorld();

const NOTE = 'CANARY-isolated-note';

let a: PackedClient;
let a2: PackedClient;
let b: PackedClient;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  await grantManageAtClient(harness.world.bea, undefined, 'bravo');
  await grantDocs(harness.world.bea, 'bravo');
  a = await packedClient('Review Iso One');
  a2 = await packedClient('Review Iso Two');
  b = await packedClient('Review Iso Bravo', 'bravo');
  for (const client of [a, a2, b])
    // oxlint-disable-next-line no-await-in-loop -- one client after another
    expect(outcome(await grade(client, { note: NOTE }))).toEqual(OK);
  await grantAtClient(tia, a.clientId, 'questionnaire', 'write');
  await grantAtClient(tia, a.clientId, 'questionnaire', 'read');
}, 180_000);

describe.skipIf(serverUrl === undefined)('voice-review isolation, one client from another', () => {
  it('another client is answered exactly as an id naming nothing', async () => {
    const before = await reviewsStored();
    for (const save of [grade, feedback])
      for (const [caller, target] of [
        [a, a2],
        [a, b],
        [a2, a],
      ] as const) {
        const fake = randomUUID();
        const from = { ...target, key: caller.key };
        // oxlint-disable-next-line no-await-in-loop -- one crossing after another
        const foreign = await save(from, { expectedRevision: 1 }, caller.person.token);
        // oxlint-disable-next-line no-await-in-loop -- its twin with a fabricated id
        const nothing = await save(
          { ...from, clientId: fake },
          { expectedRevision: 1 },
          caller.person.token,
        );
        expect(foreign.status).toBeGreaterThanOrEqual(400);
        expect(foreign.text.replaceAll(target.clientId, 'ID')).toBe(
          nothing.text.replaceAll(fake, 'ID'),
        );
        expect(foreign.text).not.toContain(NOTE);
      }
    expect(await reviewsStored()).toBe(before);
  });

  it('another client’s pack named beside the caller’s own client is a pack naming nothing', async () => {
    const before = await reviewsStored();
    for (const save of [grade, feedback])
      for (const packId of [a2.packId, b.packId]) {
        // oxlint-disable-next-line no-await-in-loop -- one pack after another
        const foreign = await save(a, { packId, expectedRevision: 1 });
        // oxlint-disable-next-line no-await-in-loop -- its twin with a fabricated id
        const nothing = await save(a, { packId: randomUUID(), expectedRevision: 1 });
        expect(outcome(foreign)).toEqual({ status: 404, code: 'NOT_FOUND' });
        expect(foreign.text).toBe(nothing.text);
      }
    expect(await reviewsStored()).toBe(before);
  });
});

describe.skipIf(serverUrl === undefined)('voice-review isolation, the business’s own staff', () => {
  it('the owner naming another business’s client is answered as for an id naming nothing', async () => {
    const before = await reviewsStored();
    const { token } = harness.world.ada;
    for (const save of [grade, feedback]) {
      const fake = randomUUID();
      // oxlint-disable-next-line no-await-in-loop -- one crossing after another
      const foreign = await save({ ...b, key: a.key }, {}, token);
      // oxlint-disable-next-line no-await-in-loop -- its twin with a fabricated id
      const nothing = await save({ ...b, key: a.key, clientId: fake }, {}, token);
      expect(outcome(foreign)).toEqual({ status: 404, code: 'NOT_FOUND' });
      expect(foreign.text.replaceAll(b.clientId, 'ID')).toBe(nothing.text.replaceAll(fake, 'ID'));
    }
    expect(await reviewsStored()).toBe(before);
  });

  it('a teammate holding the key at that client, the owner and an agent write nothing', async () => {
    const before = await reviewsStored();
    for (const token of [tiaToken, harness.world.ada.token])
      for (const save of [grade, feedback]) {
        // oxlint-disable-next-line no-await-in-loop -- each teammate against the same client
        const refused = await save(a, { expectedRevision: 1 }, token);
        expect(outcome(refused)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
      }
    for (const name of ['voice_review.verdict', 'voice_review.feedback'] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one command after another
      const agent = await call(
        harness.world.api,
        agentPath('alpha', `/${name.replace('.', '/')}`),
        { ...REVIEW_PROBES[name], clientId: a.clientId, operationId: randomUUID() },
        bearer(harness.world.agent.token),
      );
      expect(outcome(agent)).toEqual({ status: 403, code: 'DELEGATION_EXCLUDES_OPERATION' });
    }
    expect(await reviewsStored()).toBe(before);
  });
});

describe.skipIf(serverUrl === undefined)('voice-review isolation, what each reads', () => {
  it('each client reads its own review alone, and a teammate is told of none', async () => {
    for (const client of [a, a2, b])
      // oxlint-disable-next-line no-await-in-loop -- one client after another
      expect(await reviewOf(client)).toMatchObject({ samples: [{ note: NOTE, revision: 1 }] });
    expect(await reviewOf(a, tiaToken)).toBeNull();
    for (const [businessId, own] of [
      [harness.world.alpha, [a.clientId, a2.clientId]],
      [harness.world.bravo, [b.clientId]],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- what the application sees in each business
      const seen = await harness.world.db.app.withBusiness(
        businessId,
        async (tx) =>
          await tx.query<{ readonly id: string }>(
            'select client_id::text as id from public.voice_review_verdicts',
          ),
      );
      expect(seen.map((row) => row.id).toSorted()).toEqual([...own].toSorted());
    }
  });
});
