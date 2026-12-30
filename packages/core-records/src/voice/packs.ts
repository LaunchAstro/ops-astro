// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's brand voice pack published (#2739; migration 20261229105000). The caller holds the
// client's lock (`holdPackClient`) before it reads the answers and files the pack was made from,
// the lock every answer, submit and reference change takes first, and keeps it to the insert, so
// nothing the pack was made from changes between the check and the row. Rows are only ever
// added: the application role may never change or remove a pack.
//
// A client's first pack is numbered 0. Each later one is the next number after the latest, answers
// the client's open request for a refined one (#4209) and keeps its samples' ids, so a grade can be
// held against the one before. One made from the edited page in Docs (#4234) is ours: it takes the
// next number too, names no request and leaves an open one open. Nothing follows a finished pack on
// the same release.
//
// Who may reach which client is asked by the caller first; here another business's client and an
// id naming nothing are NOT_FOUND.

import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import type { VoicePackContent, VoicePackParts } from './pack-shape.ts';
import { roundsStanding } from './review-rounds.ts';
import { CLIENT_NOT_FOUND, refusing, type Refused } from './store-refusals.ts';
import { clientOf } from './voice-records.ts';

const ARCHIVED = refuseCommand(
  'CLIENT_ARCHIVED',
  ['clientId'],
  [
    'This client is archived, so no voice pack is published for it.',
    'Send client.unarchive to bring it back first.',
  ],
);

const ROUND_NOT_OPEN = refuseCommand(
  'VOICE_PACK_ROUND_NOT_OPEN',
  ['round'],
  ['Publish round 0 first; a refined round is the next number and needs the client’s request.'],
);

const FINISHED = refuseCommand(
  'VOICE_PACK_FINISHED',
  [],
  ['The review of this client’s voice pack is finished, so no round follows it.'],
);

const OTHER_SAMPLES = refuseCommand(
  'FIELD_VALUE_INVALID',
  ['samples'],
  ['Keep the ids of the sixteen samples of the round before.'],
);

const ROUND_TAKEN = refuseCommand(
  'VOICE_PACK_ROUND_TAKEN',
  ['round'],
  ['This round is already published for this client, and a published pack never changes.'],
);

/** The client locked for a publish, or why nothing may be published for it. */
export async function holdPackClient(
  tx: TenantQuery,
  clientId: string,
): Promise<CommandRefusal | undefined> {
  const client = await clientOf(tx, clientId, true);
  if (client === undefined) return CLIENT_NOT_FOUND;
  return client.archived ? ARCHIVED : undefined;
}

export interface VoicePackPublish {
  readonly clientId: string;
  readonly version: string;
  readonly round: number;
  readonly submissionId: string;
  readonly fingerprint: string;
  readonly content: VoicePackContent;
  readonly actorId: string;
  readonly operationId: string;
}

/** The pack written, under the client lock the caller holds, or refused with nothing written. */
export async function publishVoicePack(
  tx: TenantQuery,
  pack: VoicePackPublish,
): Promise<{ readonly ok: true; readonly packId: string } | Refused> {
  const { latest, openRequestId, finished } = await roundsStanding(tx, pack.clientId, pack.version);
  if (latest !== null && pack.round <= latest.round) return refusing(ROUND_TAKEN);
  if (finished) return refusing(FINISHED);
  if (
    latest === null ? pack.round !== 0 : pack.round !== latest.round + 1 || openRequestId === null
  )
    return refusing(ROUND_NOT_OPEN);
  const kept = new Set(latest?.sampleIds);
  if (latest !== null && !pack.content.samples.every((sample) => kept.has(sample.id)))
    return refusing(OTHER_SAMPLES);
  const [row] = await tx.query<{ readonly id: string }>(
    `insert into public.brand_voice_packs
       (business_id, client_id, questionnaire_version, round, submission_id, fingerprint, parts,
        samples, published_by_actor_id, operation_id, request_id)
     values ($1, $2::uuid, $3, $4, $5::uuid, $6, $7::text::jsonb, $8::text::jsonb, $9, $10,
             $11::uuid)
     on conflict (business_id, client_id, questionnaire_version, round) do nothing
     returning id::text as id`,
    [
      tx.businessId,
      pack.clientId,
      pack.version,
      pack.round,
      pack.submissionId,
      pack.fingerprint,
      JSON.stringify(pack.content.parts),
      JSON.stringify(pack.content.samples),
      pack.actorId,
      pack.operationId,
      openRequestId,
    ],
  );
  return row === undefined ? refusing(ROUND_TAKEN) : { ok: true, packId: row.id };
}

/** A client's latest pack, whatever release it is on, as the next round of ours starts from it. */
export interface LatestVoicePack {
  readonly packId: string;
  readonly version: string;
  readonly round: number;
  readonly parts: VoicePackParts;
  /** Whether its review is finished, so that nothing follows it. */
  readonly finished: boolean;
}

export async function latestVoicePack(
  tx: TenantQuery,
  clientId: string,
): Promise<LatestVoicePack | undefined> {
  const [row] = await tx.query<LatestVoicePack>(
    `select p.id::text as "packId", p.questionnaire_version as version, p.round, p.parts,
            exists (select 1 from public.voice_review_finishes f
                     where f.business_id = $1 and f.client_id = $2::uuid and f.pack_id = p.id)
              as finished
       from public.brand_voice_packs p
      where p.business_id = $1 and p.client_id = $2::uuid
      order by p.published_at desc, p.id desc limit 1`,
    [tx.businessId, clientId],
  );
  return row;
}

/**
 * A round of ours after `latest`, under the client lock the caller has held since it read it: the
 * parts given, and the samples, the submission and the fingerprint of the round before.
 */
export async function publishEditedPack(
  tx: TenantQuery,
  edited: {
    readonly clientId: string;
    readonly latest: LatestVoicePack;
    readonly parts: VoicePackParts;
    readonly actorId: string;
    readonly operationId: string;
  },
): Promise<{ readonly ok: true; readonly packId: string; readonly round: number } | Refused> {
  if (edited.latest.finished) return refusing(FINISHED);
  const [row] = await tx.query<{ readonly packId: string; readonly round: number }>(
    `insert into public.brand_voice_packs
       (business_id, client_id, questionnaire_version, round, submission_id, fingerprint, parts,
        samples, published_by_actor_id, operation_id)
     select business_id, client_id, questionnaire_version, round + 1, submission_id, fingerprint,
            $4::text::jsonb, samples, $5, $6
       from public.brand_voice_packs
      where business_id = $1 and client_id = $2::uuid and id = $3::uuid
     returning id::text as "packId", round`,
    [
      tx.businessId,
      edited.clientId,
      edited.latest.packId,
      JSON.stringify(edited.parts),
      edited.actorId,
      edited.operationId,
    ],
  );
  if (row === undefined) throw new Error('a round of ours: the held latest pack is gone');
  return { ok: true, ...row };
}
