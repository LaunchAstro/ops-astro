// SPDX-License-Identifier: AGPL-3.0-only
//
// What the voice review proofs (#2740) add to the voice pack world: a client whose first pack is
// published, its two saves over the person route, what `voice_pack.get` gives back, and every
// stored review as one digest a refusal must leave alone. All made up.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { bearer, call, personPath, type Answer, type World } from '../acceptance/world.ts';
import { as, harness, outcome } from '../authority/c32-clients-world.ts';
import {
  OK,
  handoffFingerprint,
  packBody,
  publish,
  submittedClient,
  type Key,
  type SubmittedClient,
} from './questionnaire-pack-world.ts';

export const SAMPLE = 'website-page-1';

export interface PackedClient extends SubmittedClient {
  readonly packId: string;
}

/** A client whose first pack its business's owner has published. */
export async function packedClient(name: string, key: Key = 'alpha'): Promise<PackedClient> {
  const client = await submittedClient(name, key);
  const token = key === 'alpha' ? harness.world.ada.token : harness.world.bea.token;
  const fingerprint = await handoffFingerprint(client.clientId, key);
  const answer = await publish(packBody(client.clientId, fingerprint), token, key);
  expect(outcome(answer), name).toEqual(OK);
  const detail = answer.body['detail'] as Readonly<Record<string, unknown>>;
  return { ...client, packId: String(detail['packId']) };
}

type Fields = Readonly<Record<string, unknown>>;

/** One request over the person route, to the world's own API or to the one a race gives it. */
const send = async (
  path: string,
  body: Fields,
  token: string,
  key: Key,
  api: World['api'] = harness.world.api,
): Promise<Answer> => await call(api, personPath(key, path), body, bearer(token));

/** The client's own save of one sample, any field replaced by `fields`. */
export const grade = async (
  client: PackedClient,
  fields: Fields = {},
  token: string = client.person.token,
  api?: World['api'],
): Promise<Answer> =>
  await send(
    '/voice_review/verdict',
    {
      operationId: randomUUID(),
      clientId: client.clientId,
      packId: client.packId,
      sampleId: SAMPLE,
      verdict: 'close',
      note: '',
      expectedRevision: 0,
      ...fields,
    },
    token,
    client.key,
    api,
  );

/** The client's own save of its overall feedback, any field replaced by `fields`. */
export const feedback = async (
  client: PackedClient,
  fields: Fields = {},
  token: string = client.person.token,
  api?: World['api'],
): Promise<Answer> =>
  await send(
    '/voice_review/feedback',
    {
      operationId: randomUUID(),
      clientId: client.clientId,
      packId: client.packId,
      whatWorks: '',
      whatToChange: '',
      otherNotes: '',
      expectedRevision: 0,
      ...fields,
    },
    token,
    client.key,
    api,
  );

/** The review `voice_pack.get` gives a caller, the client's own login unless named. */
export async function reviewOf(
  client: PackedClient,
  token: string = client.person.token,
): Promise<unknown> {
  const read = await as('/voice_pack/get', { clientId: client.clientId }, token, client.key);
  expect(outcome(read)).toEqual(OK);
  return read.body['packReview'];
}

/** Every stored review of every business as one digest. */
export async function reviewsStored(): Promise<string> {
  const [row] = await harness.world.db.admin.execute<{ readonly digest: string }>(
    `select md5(
       (select coalesce(string_agg(t::text, '|' order by t::text), '')
          from public.voice_review_verdicts t) || '#' ||
       (select coalesce(string_agg(t::text, '|' order by t::text), '')
          from public.voice_review_feedback t)) as digest`,
  );
  return String(row?.digest);
}
