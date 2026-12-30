// SPDX-License-Identifier: AGPL-3.0-only
//
// The writes only a client's own login makes, refused to the whole cast: a caller each is
// permitted to, and its body. A client's AI choice, and its review of its voice pack (#2740),
// whose pack is written here by hand as a publish leaves it.

import { randomUUID } from 'node:crypto';
import type { CommandName } from '../../packages/core-wire/src/index.ts';
import { madeUpParts, madeUpSamples } from '../records/questionnaire-pack-made-up.ts';
import {
  REVIEW_PROBES,
  isReviewName,
  type ReviewName,
} from '../records/questionnaire-review-made-up.ts';
import { clientAiCaller } from './client-ai-caller.ts';
import type { Caller, World } from './world.ts';

type ClientOwnName = 'client.set_ai_permission' | ReviewName;

export const isClientOwn = (name: string): name is ClientOwnName & CommandName =>
  name === 'client.set_ai_permission' || isReviewName(name);

/** A first pack on a client of alpha, made from a submission of its own; its id. */
async function packOn(world: World, clientId: string): Promise<string> {
  const packId = randomUUID();
  await world.db.admin.execute(
    `with submission as (
       insert into public.questionnaire_submissions
         (business_id, id, client_id, version, answers, record_revision, submitted_by_actor_id,
          operation_id)
       values ($1, gen_random_uuid(), $2, 'voice-2026-10-22-v5', '{}'::jsonb, 1, $3,
               gen_random_uuid()::text)
       returning id)
     insert into public.brand_voice_packs
       (business_id, id, client_id, questionnaire_version, round, submission_id, fingerprint,
        parts, samples, published_by_actor_id, operation_id)
     select $1, $4, $2, 'voice-2026-10-22-v5', 0, s.id, repeat('0', 64), $5::text::jsonb,
            $6::text::jsonb, $3, 'made-up'
       from submission s`,
    [
      world.alpha,
      clientId,
      world.ada.actorId,
      packId,
      JSON.stringify(madeUpParts('Made up')),
      JSON.stringify(madeUpSamples('Made up')),
    ],
  );
  return packId;
}

/** The one caller this write is permitted to, and a body it is applied with. */
export async function clientOwnCall(
  world: World,
  name: ClientOwnName,
): Promise<{ readonly caller: Caller; readonly body: Readonly<Record<string, unknown>> }> {
  const { caller, clientId } = await clientAiCaller(world);
  // Turning AI off passes a shut gate, as a stop control does.
  if (!isReviewName(name)) return { caller, body: { clientId, enabled: false } };
  return {
    caller,
    body: { ...REVIEW_PROBES[name], clientId, packId: await packOn(world, clientId) },
  };
}

/** The same as the statement capture sends it. */
export async function clientOwnCapture(
  world: World,
  name: ClientOwnName & CommandName,
): Promise<{
  readonly name: CommandName;
  readonly prefix: 'person';
  readonly token: Caller['token'];
  readonly body: Readonly<Record<string, unknown>>;
}> {
  const { caller, body } = await clientOwnCall(world, name);
  return { name, prefix: 'person', token: caller.token, body };
}
