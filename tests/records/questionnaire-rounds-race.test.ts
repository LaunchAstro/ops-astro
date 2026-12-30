// SPDX-License-Identifier: AGPL-3.0-only
//
// A voice pack's grades, requests and finishes sent at once (#4209). Both are seen waiting at the
// client's lock before it is let go, so whichever is first, a request and a finish count the grades
// that stand, one request and one finish is written, and a grade never lands on a round that has
// closed. All made up.

import { describe, expect, it } from 'vitest';
import { gradeAll } from '../acceptance/voice-pack-seed.ts';
import { serverUrl, type World } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { twoAtClientLock } from './questionnaire-pack-at-once.ts';
import { OK } from './questionnaire-pack-world.ts';
import {
  act,
  grade,
  packedClient,
  reviewOf,
  type PackedClient,
} from './questionnaire-review-world.ts';

useClientsWorld();

const ASK = 'voice_review/request_refinement';
const FINISH = 'voice_review/finish';

const graded = async (name: string): Promise<PackedClient> => {
  const client = await packedClient(name);
  await gradeAll(harness.world, client.packId);
  return client;
};

const rowsOf = async (table: 'requests' | 'finishes', clientId: string): Promise<number> => {
  const [row] = await harness.world.db.admin.execute<{ readonly n: number }>(
    `select count(*)::int as n from public.voice_review_${table} where client_id = $1`,
    [clientId],
  );
  return row?.n ?? -1;
};

const byStatus = (x: { status: number }, y: { status: number }): number => x.status - y.status;

describe.skipIf(serverUrl === undefined)('a voice pack’s grade against its end, at once', () => {
  it.each([1, 2, 3])('a grade taken back against a request, turn %i', async (turn) => {
    const client = await graded(`Race Grade Request ${turn}`);
    const { token } = client.person;
    const [saved, asked] = await twoAtClientLock(
      client.clientId,
      async (api) => await grade(client, { verdict: null, expectedRevision: 1 }, token, api),
      async (api) => await act(ASK, client, token, api),
    );
    // The grade first: fifteen stand and the request is refused. The request first: it closes.
    expect([
      [OK.code, 'VOICE_REVIEW_INCOMPLETE'],
      ['VOICE_REVIEW_CLOSED', OK.code],
    ]).toContainEqual([saved.code, asked.code]);
    expect(await rowsOf('requests', client.clientId)).toBe(asked.code === OK.code ? 1 : 0);
  });

  it.each([1, 2, 3])('a grade changed against a finish, turn %i', async (turn) => {
    const client = await graded(`Race Grade Finish ${turn}`);
    const { token } = client.person;
    const [saved, finished] = await twoAtClientLock(
      client.clientId,
      async (api) => await grade(client, { verdict: 'close', expectedRevision: 1 }, token, api),
      async (api) => await act(FINISH, client, token, api),
    );
    expect([
      [OK.code, 'VOICE_REVIEW_INCOMPLETE'],
      ['VOICE_PACK_FINISHED', OK.code],
    ]).toContainEqual([saved.code, finished.code]);
    const ended = finished.code === OK.code;
    expect(await rowsOf('finishes', client.clientId)).toBe(ended ? 1 : 0);
    expect(await reviewOf(client)).toMatchObject({
      samples: expect.arrayContaining([
        expect.objectContaining({ verdict: ended ? 'sounds_like_us' : 'close' }),
      ]) as unknown,
    });
  });
});

describe.skipIf(serverUrl === undefined)('a voice pack’s end asked for twice at once', () => {
  it('two requests leave one, the other refused by name', async () => {
    const client = await graded('Race Two Requests');
    const ask = async (api: World['api']) => await act(ASK, client, client.person.token, api);
    const answers = await twoAtClientLock(client.clientId, ask, ask);
    const outcomes = answers.map((answer) => outcome(answer));
    expect(outcomes.toSorted(byStatus)).toEqual([OK, { status: 409, code: 'VOICE_REVIEW_CLOSED' }]);
    expect(await rowsOf('requests', client.clientId)).toBe(1);
  });

  it('two finishes, the client’s and the team’s, leave one', async () => {
    const client = await graded('Race Two Finishes');
    const answers = await twoAtClientLock(
      client.clientId,
      async (api) => await act(FINISH, client, client.person.token, api),
      async (api) => await act('voice_pack/mark_ready', client, harness.world.ada.token, api),
    );
    const outcomes = answers.map((answer) => outcome(answer));
    expect(outcomes.toSorted(byStatus)).toEqual([OK, { status: 409, code: 'VOICE_PACK_FINISHED' }]);
    expect(await rowsOf('finishes', client.clientId)).toBe(1);
  });
});
