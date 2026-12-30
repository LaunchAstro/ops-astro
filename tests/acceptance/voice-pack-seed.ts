// SPDX-License-Identifier: AGPL-3.0-only
//
// A made-up client's voice pack written by hand, as a publish leaves it, and its sixteen grades,
// as the client's own login leaves them: what the catalogue suites need before an act on either.

import { randomUUID } from 'node:crypto';
import { addClient } from '../commands/fixture.ts';
import {
  MADE_UP_WORDS,
  madeUpParts,
  madeUpSamples,
} from '../records/questionnaire-pack-made-up.ts';
import type { World as WholeWorld } from './world.ts';

/** What a pack made by hand asks of the world. */
type World = Pick<WholeWorld, 'ada' | 'alpha' | 'db'>;

/** A first pack on a client of alpha, made from a submission of its own; its id. */
export async function packOn(world: World, clientId: string): Promise<string> {
  const packId = randomUUID();
  await world.db.admin.execute(
    `with submission as (
       insert into public.questionnaire_submissions
         (business_id, id, client_id, version, answers, record_revision, submitted_by_actor_id,
          operation_id)
       values ($1, gen_random_uuid(), $2, 'voice-2026-10-22-v5', $7::text::jsonb, 1, $3,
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
      JSON.stringify({
        q_9b3091711feb: { main: MADE_UP_WORDS.join(' '), followup: '', note: '' },
      }),
    ],
  );
  return packId;
}

/** Every sample of the pack graded `sounds_like_us`. */
export async function gradeAll(world: World, packId: string): Promise<void> {
  await world.db.admin.execute(
    `insert into public.voice_review_verdicts
       (business_id, client_id, pack_id, sample_id, revision, verdict, note, saved_by_actor_id,
        operation_id)
     select p.business_id, p.client_id, p.id, s ->> 'id', 1, 'sounds_like_us', '',
            p.published_by_actor_id, 'made-up'
       from public.brand_voice_packs p, jsonb_array_elements(p.samples) s
      where p.id = $1`,
    [packId],
  );
}

/** A new client of alpha with a first pack its login has graded whole, for the team's finish. */
export async function gradedPack(
  world: World,
): Promise<{ readonly clientId: string; readonly packId: string }> {
  const { ada } = world;
  if (ada.personId === null || ada.actorId === null) throw new Error('the admin needs a person');
  const clientId = randomUUID();
  await addClient(world.db.app, world.alpha, clientId, {
    personId: ada.personId,
    actorId: ada.actorId,
    presented: ada.presented,
  });
  const packId = await packOn(world, clientId);
  await gradeAll(world, packId);
  return { clientId, packId };
}
