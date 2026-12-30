// SPDX-License-Identifier: AGPL-3.0-only
//
// What the voice pack proofs (#2739) add to the brand voice worlds: a client whose own client
// person has submitted, the operator's package made from `questionnaire.handoff`,
// `voice_pack.publish` over the person route, and the stored packs a refusal must leave alone.
// Every name, answer and pack is made up.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { Answer } from '../acceptance/world.ts';
import { as, harness, member, outcome } from '../authority/c32-clients-world.ts';
import { grantTo, WHOLE_BUSINESS } from '../commands/fixture.ts';
import { clientPerson, type ClientPerson } from './brand-voice-world.ts';
import { READY_AT, fill, submit } from './brand-voice-submit-world.ts';
import { freshClient } from './client-record-world.ts';
import { madeUpParts, madeUpSamples } from './questionnaire-pack-made-up.ts';

export type Key = 'alpha' | 'bravo';
export const OK = { status: 200, code: 'ok' };

const ownerToken = (key: Key): string =>
  key === 'alpha' ? harness.world.ada.token : harness.world.bea.token;

/** `docs:write` across the business, which a publish asks beside its own key to file its page. */
export async function grantDocs(
  who: unknown,
  key: Key = 'alpha',
  action: 'read' | 'write' = 'write',
): Promise<void> {
  const businessId = key === 'alpha' ? harness.world.alpha : harness.world.bravo;
  await harness.world.db.app.withBusiness(businessId, async (tx) => {
    await grantTo(tx, member(who), action, WHOLE_BUSINESS, false, 'docs');
  });
}

export interface SubmittedClient {
  readonly clientId: string;
  readonly person: ClientPerson;
  readonly key: Key;
  /** In every answer of this client. */
  readonly marker: string;
}

/** A client whose own client person answered enough to submit, and submitted. */
export async function submittedClient(name: string, key: Key = 'alpha'): Promise<SubmittedClient> {
  const { id } = await freshClient(name, ownerToken(key), key);
  const person = await clientPerson(id, ['read', 'write'], key);
  const marker = `CANARY-pack-answer-${randomUUID().slice(0, 8)}`;
  await fill(id, READY_AT, person.actorId, marker, key);
  expect(outcome(await submit(id, { token: person.token, key })), `${name}'s submit`).toEqual(OK);
  return { clientId: id, person, key, marker };
}

/** The fingerprint `questionnaire.handoff` gives the business's owner now. */
export async function handoffFingerprint(clientId: string, key: Key = 'alpha'): Promise<string> {
  const read = await as('/questionnaire/handoff', { clientId }, ownerToken(key), key);
  expect(outcome(read), `questionnaire.handoff ${clientId}`).toEqual(OK);
  return String((read.body['handoff'] as Record<string, unknown>)['fingerprint']);
}

export interface PackBody {
  readonly operationId: string;
  readonly clientId: string;
  readonly round: unknown;
  readonly fingerprint: unknown;
  readonly parts: unknown;
  readonly samples: unknown;
}

/** The operator's package for a client, `marker` in every text of it. */
export const packBody = (
  clientId: string,
  fingerprint: string,
  marker = 'A made-up pack',
): PackBody => ({
  operationId: randomUUID(),
  clientId,
  round: 0,
  fingerprint,
  parts: madeUpParts(marker),
  samples: madeUpSamples(marker),
});

/** `voice_pack.publish` over the person route. */
export const publish = async (
  body: PackBody,
  token: string = harness.world.ada.token,
  key: Key = 'alpha',
): Promise<Answer> => await as('/voice_pack/publish', { ...body }, token, key);

/** Every stored pack of every business as one digest: a refusal leaves it unchanged. */
export async function packsStored(): Promise<string> {
  const [row] = await harness.world.db.admin.execute<{ readonly digest: string }>(
    `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest
       from public.brand_voice_packs t`,
  );
  return String(row?.digest);
}

/** How many packs a client has, read from the table itself. */
export async function packCount(clientId: string): Promise<number> {
  const [row] = await harness.world.db.admin.execute<{ readonly n: number }>(
    'select count(*)::int as n from public.brand_voice_packs where client_id = $1',
    [clientId],
  );
  return row?.n ?? -1;
}
