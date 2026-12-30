// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// A graded voice pack goes on (#4209): the client asks for a refined round, three times at most,
// or finishes; the team publishes what was asked for, reads every round's review, or finishes.
// Fifteen grades, a fourth request, a finish with one sample not "sounds like us" and a round
// nobody asked for are each refused by name with nothing written. All made up.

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
import { grantAtClient } from './brand-voice-world.ts';
import { madeUpSamples } from './questionnaire-pack-made-up.ts';
import { OK, grantDocs, packCount, packsStored } from './questionnaire-pack-world.ts';
import {
  SAMPLE,
  act,
  feedback,
  grade,
  onRound,
  packedClient,
  publishRound,
  reviewsStored,
  type PackedClient,
} from './questionnaire-review-world.ts';

useClientsWorld();

const ASK = 'voice_review/request_refinement';
const FINISH = 'voice_review/finish';
const READY = 'voice_pack/mark_ready';
const conflict = (code: string) => ({ status: 409, code });

const gradedClient = async (name: string): Promise<PackedClient> => {
  const client = await packedClient(name);
  await gradeAll(harness.world, client.packId);
  return client;
};

const standingOf = async (client: PackedClient): Promise<unknown> => {
  const { clientId, person } = client;
  const { body } = await as('/voice_pack/get', { clientId }, person.token);
  return [body['standing'], body['refinementsLeft']];
};

describe.skipIf(serverUrl === undefined)('a refined round of a voice pack', () => {
  it('is asked for once every sample is graded, closes the round and is answered by the next', async () => {
    const client = await gradedClient('Round Asked');
    expect(await standingOf(client)).toEqual(['ready_for_review', 3]);
    expect(outcome(await grade(client, { verdict: null, expectedRevision: 1 }))).toEqual(OK);
    const before = await reviewsStored();
    const short = await act(ASK, client);
    expect(outcome(short)).toEqual(conflict('VOICE_REVIEW_INCOMPLETE'));
    expect(short.text).toContain('15 of 16');
    expect(await reviewsStored()).toBe(before);

    expect(outcome(await grade(client, { verdict: 'not_us', expectedRevision: 2 }))).toEqual(OK);
    expect(outcome(await publishRound(client, 1))).toEqual(conflict('VOICE_PACK_ROUND_NOT_OPEN'));
    expect(outcome(await act(ASK, client))).toEqual(OK);
    expect(await standingOf(client)).toEqual(['being_refined', 2]);
    expect(outcome(await act(ASK, client))).toEqual(conflict('VOICE_REVIEW_CLOSED'));
    expect(outcome(await grade(client, { expectedRevision: 3 }))).toEqual(
      conflict('VOICE_REVIEW_CLOSED'),
    );
    expect(outcome(await feedback(client))).toEqual(conflict('VOICE_REVIEW_CLOSED'));

    expect(outcome(await publishRound(client, 2))).toEqual(conflict('VOICE_PACK_ROUND_NOT_OPEN'));
    const others = madeUpSamples('Other').map((sample) =>
      Object.assign(sample, { id: `${sample['id']}-b` }),
    );
    const renamed = await publishRound(client, 1, others);
    expect(outcome(renamed)).toEqual({ status: 422, code: 'FIELD_VALUE_INVALID' });
    expect(renamed.body['names']).toEqual(['samples']);
    const next = onRound(client, await publishRound(client, 1));
    expect(await standingOf(client)).toEqual(['ready_for_review', 2]);
    expect(outcome(await grade(next))).toEqual(OK);
    expect(outcome(await publishRound(client, 2))).toEqual(conflict('VOICE_PACK_ROUND_NOT_OPEN'));
    expect(await packCount(client.clientId)).toBe(2);
  });

  it('may be asked for three times and no more', async () => {
    let client = await packedClient('Round Fourth');
    for (const round of [1, 2, 3]) {
      // oxlint-disable-next-line no-await-in-loop -- one round after another
      await gradeAll(harness.world, client.packId);
      // oxlint-disable-next-line no-await-in-loop -- one round after another
      expect(outcome(await act(ASK, client)), `request ${round}`).toEqual(OK);
      // oxlint-disable-next-line no-await-in-loop -- one round after another
      client = onRound(client, await publishRound(client, round));
    }
    await gradeAll(harness.world, client.packId);
    expect(await standingOf(client)).toEqual(['ready_for_review', 0]);
    const before = await reviewsStored();
    expect(outcome(await act(ASK, client))).toEqual(conflict('VOICE_REVIEW_NO_ROUNDS_LEFT'));
    expect(await reviewsStored()).toBe(before);
    expect(outcome(await act(FINISH, client))).toEqual(OK);
  });
});

describe.skipIf(serverUrl === undefined)('a finished voice pack', () => {
  it('needs every sample to sound like the client, and then takes nothing more', async () => {
    const client = await gradedClient('Finish');
    expect(outcome(await grade(client, { expectedRevision: 1 }))).toEqual(OK);
    for (const [name, token] of [
      [FINISH, client.person.token],
      [READY, harness.world.ada.token],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one finish after another
      const short = await act(name, client, token);
      expect(outcome(short), name).toEqual(conflict('VOICE_REVIEW_INCOMPLETE'));
    }
    expect(
      outcome(await grade(client, { verdict: 'sounds_like_us', expectedRevision: 2 })),
    ).toEqual(OK);
    expect(outcome(await act(FINISH, client))).toEqual(OK);
    expect(await standingOf(client)).toEqual(['finished', 3]);
    const [reviews, packs] = [await reviewsStored(), await packsStored()];
    const finished = conflict('VOICE_PACK_FINISHED');
    for (const late of [
      await act(FINISH, client),
      await act(ASK, client),
      await act(READY, client, harness.world.ada.token),
      await grade(client, { expectedRevision: 3 }),
      await feedback(client),
      await publishRound(client, 1),
    ])
      expect(outcome(late)).toEqual(finished);
    expect(await reviewsStored()).toBe(reviews);
    expect(await packsStored()).toBe(packs);
  });

  it('is the team’s to mark, but never over the client’s open request; the client may finish instead', async () => {
    const marked = await gradedClient('Marked Ready');
    expect(outcome(await act(READY, marked, harness.world.ada.token))).toEqual(OK);
    expect(await standingOf(marked)).toEqual(['finished', 3]);
    const asked = await gradedClient('Asked Then Finished');
    expect(outcome(await act(ASK, asked))).toEqual(OK);
    expect(outcome(await act(READY, asked, harness.world.ada.token))).toEqual(
      conflict('VOICE_REVIEW_CLOSED'),
    );
    expect(outcome(await act(FINISH, asked))).toEqual(OK);
    expect(outcome(await publishRound(asked, 1))).toEqual(conflict('VOICE_PACK_FINISHED'));
  });
});

describe.skipIf(serverUrl === undefined)('voice-pack rounds isolation', () => {
  let a: PackedClient;
  let a2: PackedClient;
  let b: PackedClient;

  beforeAll(async () => {
    if (serverUrl === undefined) return;
    await grantManageAtClient(harness.world.bea, undefined, 'bravo');
    await grantDocs(harness.world.bea, 'bravo');
    a = await gradedClient('Rounds Iso One');
    a2 = await gradedClient('Rounds Iso Two');
    b = await packedClient('Rounds Iso Bravo', 'bravo');
    await grantManageAtClient(tia, a.clientId);
    await grantAtClient(tia, a.clientId, 'questionnaire', 'write');
    await grantAtClient(harness.world.mia, a.clientId, 'questionnaire', 'read');
  }, 180_000);

  it('asking and finishing are the client’s own; the team’s finish and read need manage; an agent has none', async () => {
    const before = await reviewsStored();
    const denied = { status: 403, code: 'SCOPE_NOT_GRANTED' };
    const { ada, mia } = harness.world;
    for (const [name, token] of [
      [ASK, tiaToken],
      [ASK, ada.token],
      [FINISH, tiaToken],
      [FINISH, ada.token],
      [READY, a.person.token],
      [READY, mia.token],
    ] as const)
      // oxlint-disable-next-line no-await-in-loop -- one caller after another
      expect(outcome(await act(name, a, token)), name).toEqual(denied);
    for (const token of [a.person.token, mia.token]) {
      // oxlint-disable-next-line no-await-in-loop -- one reader after another
      const read = await as('/voice_pack/feedback', { clientId: a.clientId }, token);
      expect(outcome(read)).toEqual(denied);
    }
    for (const name of [ASK, FINISH, READY, 'voice_pack/feedback']) {
      // oxlint-disable-next-line no-await-in-loop -- one operation after another
      const agent = await call(
        harness.world.api,
        agentPath('alpha', `/${name}`),
        { operationId: randomUUID(), clientId: a.clientId, packId: a.packId },
        bearer(harness.world.agent.token),
      );
      expect(outcome(agent), name).toEqual({ status: 403, code: 'DELEGATION_EXCLUDES_OPERATION' });
    }
    expect(await reviewsStored()).toBe(before);
  });

  it('a client or pack out of reach is answered as an id naming nothing', async () => {
    const before = await reviewsStored();
    const fake = randomUUID();
    for (const [name, token, target] of [
      [ASK, a.person.token, a2],
      [FINISH, a.person.token, a2],
      [READY, tiaToken, a2],
      [READY, tiaToken, b],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one crossing after another
      const foreign = await act(name, { ...target, key: 'alpha' }, token);
      // oxlint-disable-next-line no-await-in-loop -- its twin with a fabricated id
      const nothing = await act(name, { ...target, clientId: fake, key: 'alpha' }, token);
      expect(foreign.status, name).toBeGreaterThanOrEqual(400);
      expect(foreign.text.replaceAll(target.clientId, 'ID')).toBe(
        nothing.text.replaceAll(fake, 'ID'),
      );
      // oxlint-disable-next-line no-await-in-loop -- another client's pack beside the caller's own
      const crossed = await act(name, { ...a, packId: target.packId }, token);
      expect(outcome(crossed), name).toEqual({ status: 404, code: 'NOT_FOUND' });
    }
    for (const target of [a2, b]) {
      const { clientId } = target;
      // oxlint-disable-next-line no-await-in-loop -- one client after another
      const read = await as('/voice_pack/feedback', { clientId }, tiaToken);
      expect(read.status).toBe(404);
      expect(read.text).not.toContain(target.packId);
    }
    expect(await reviewsStored()).toBe(before);
  });

  it('the team reads every round with the client’s review of it, the latest first', async () => {
    const note = 'A note for the operator';
    expect(outcome(await grade(a, { verdict: 'close', note, expectedRevision: 1 }))).toEqual(OK);
    expect(outcome(await feedback(a, { whatToChange: note }))).toEqual(OK);
    expect(outcome(await act(ASK, a))).toEqual(OK);
    const next = onRound(a, await publishRound(a, 1));
    const read = await as('/voice_pack/feedback', { clientId: a.clientId }, tiaToken);
    expect(outcome(read)).toEqual(OK);
    const rounds = read.body['rounds'] as readonly Readonly<Record<string, unknown>>[];
    expect(rounds).toHaveLength(2);
    expect(rounds[0]).toMatchObject({
      packId: next.packId,
      round: 1,
      asked: true,
      requestedAt: null,
      finished: null,
      samples: [],
      feedback: null,
    });
    expect(rounds[1]).toMatchObject({
      packId: a.packId,
      round: 0,
      asked: false,
      requestedAt: expect.any(String) as unknown,
      feedback: { whatToChange: note, revision: 1 },
    });
    expect(rounds[1]?.['samples']).toHaveLength(16);
    expect(rounds[1]?.['samples']).toContainEqual({
      sampleId: SAMPLE,
      verdict: 'close',
      note,
      revision: 2,
    });
    const audited = await harness.world.db.admin.execute<Record<string, unknown>>(
      "select * from public.audit_events where command = 'voice_pack.feedback'",
    );
    expect(audited.length).toBeGreaterThan(0);
    expect(JSON.stringify(audited)).not.toContain(note);
  });
});
