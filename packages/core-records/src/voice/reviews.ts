// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's grades and feedback on its voice pack (#2740; migration 20261229110200). Each save
// is a new row, the next revision of what it saves, and is written only on the revision it was
// made on. The caller holds the client's lock (`holdPackClient`), which a publish takes too, so a
// save never lands on a round that has just been followed.
//
// Only the client's latest pack takes a review: another client's pack and an id naming nothing are
// one answer, NOT_FOUND, and this client's earlier round is refused by name.

import { refuseCommand } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import type {
  VoiceFeedbackText,
  VoiceReview,
  VoiceSampleReview,
  VoiceVerdict,
} from './review-shape.ts';
import { refusing, type Refused } from './store-refusals.ts';

const PACK_NOT_FOUND = refuseCommand(
  'NOT_FOUND',
  ['packId'],
  ['No voice pack of this client has that id. Read voice_pack.get for the latest.'],
);

const CLOSED = refuseCommand(
  'VOICE_REVIEW_CLOSED',
  ['packId'],
  ['A later round of this voice pack is there. Read voice_pack.get and review that one.'],
);

const ASKED = refuseCommand(
  'VOICE_REVIEW_CLOSED',
  ['packId'],
  ['A refined round has been asked for, so this one takes no more changes.'],
);

const FINISHED = refuseCommand(
  'VOICE_PACK_FINISHED',
  ['packId'],
  ['This voice pack is finished, and a finished pack never changes.'],
);

const NOT_IN_PACK = refuseCommand(
  'FIELD_VALUE_INVALID',
  ['sampleId'],
  ['Send sampleId as the id of one of this pack’s samples.'],
);

const STALE = refuseCommand(
  'VERSION_STALE',
  ['expectedRevision'],
  ['This was saved somewhere else since you read it. Read voice_pack.get for what is saved.'],
);

export interface OpenPack {
  readonly id: string;
  readonly version: string;
  readonly sampleIds: readonly string[];
}

/**
 * The pack a review may be written on, under the client lock the caller holds, or why not.
 * `askedToo` lets a round through that a refined one has been asked for after.
 */
export async function openPackOf(
  tx: TenantQuery,
  clientId: string,
  packId: string,
  askedToo = false,
): Promise<{ readonly ok: true; readonly pack: OpenPack } | Refused> {
  const rows = await tx.query<OpenPack & { readonly asked: boolean; readonly finished: boolean }>(
    `select p.id::text as id, p.questionnaire_version as version,
            (select json_agg(s ->> 'id') from jsonb_array_elements(p.samples) s) as "sampleIds",
            exists (select 1 from public.voice_review_requests r
                     where r.business_id = $1 and r.client_id = $2::uuid and r.pack_id = p.id)
              as asked,
            exists (select 1 from public.voice_review_finishes f
                     where f.business_id = $1 and f.client_id = $2::uuid and f.pack_id = p.id)
              as finished
       from public.brand_voice_packs p
      where p.business_id = $1 and p.client_id = $2::uuid
      order by p.published_at desc, p.id desc`,
    [tx.businessId, clientId],
  );
  const pack = rows.find((row) => row.id === packId);
  if (pack === undefined) return refusing(PACK_NOT_FOUND);
  if (pack !== rows[0]) return refusing(CLOSED);
  if (pack.finished) return refusing(FINISHED);
  return pack.asked && !askedToo ? refusing(ASKED) : { ok: true, pack };
}

interface Save {
  readonly clientId: string;
  readonly packId: string;
  /** The revision the save was made on: 0 for the first. */
  readonly revision: number;
  readonly actorId: string;
  readonly operationId: string;
}

type Saved = { readonly ok: true; readonly revision: number } | Refused;

const savedOr = ([row]: readonly { readonly revision: number }[]): Saved =>
  row === undefined ? refusing(STALE) : { ok: true, revision: row.revision };

/** One sample's verdict and note, saved on the revision named or refused with nothing written. */
export async function saveSampleReview(
  tx: TenantQuery,
  save: Save & {
    readonly sampleId: string;
    readonly verdict: VoiceVerdict | null;
    readonly note: string;
  },
): Promise<Saved> {
  const open = await openPackOf(tx, save.clientId, save.packId);
  if (!open.ok) return open;
  if (!open.pack.sampleIds.includes(save.sampleId)) return refusing(NOT_IN_PACK);
  const rows = await tx.query<{ readonly revision: number }>(
    `insert into public.voice_review_verdicts
       (business_id, client_id, pack_id, sample_id, revision, verdict, note, saved_by_actor_id,
        operation_id)
     select $1::uuid, $2::uuid, $3::uuid, $4::text, $5::int + 1, $6::text, $7::text, $8::uuid,
            $9::text
      where $5::int = (select coalesce(max(v.revision), 0) from public.voice_review_verdicts v
                        where v.business_id = $1::uuid and v.client_id = $2::uuid
                          and v.pack_id = $3::uuid and v.sample_id = $4::text)
     returning revision`,
    [
      tx.businessId,
      save.clientId,
      save.packId,
      save.sampleId,
      save.revision,
      save.verdict,
      save.note,
      save.actorId,
      save.operationId,
    ],
  );
  return savedOr(rows);
}

/** The pack's overall feedback, saved the same way. */
export async function savePackFeedback(
  tx: TenantQuery,
  save: Save & VoiceFeedbackText,
): Promise<Saved> {
  const open = await openPackOf(tx, save.clientId, save.packId);
  if (!open.ok) return open;
  const rows = await tx.query<{ readonly revision: number }>(
    `insert into public.voice_review_feedback
       (business_id, client_id, pack_id, revision, what_works, what_to_change, other_notes,
        saved_by_actor_id, operation_id)
     select $1::uuid, $2::uuid, $3::uuid, $4::int + 1, $5::text, $6::text, $7::text, $8::uuid,
            $9::text
      where $4::int = (select coalesce(max(f.revision), 0) from public.voice_review_feedback f
                        where f.business_id = $1::uuid and f.client_id = $2::uuid
                          and f.pack_id = $3::uuid)
     returning revision`,
    [
      tx.businessId,
      save.clientId,
      save.packId,
      save.revision,
      save.whatWorks,
      save.whatToChange,
      save.otherNotes,
      save.actorId,
      save.operationId,
    ],
  );
  return savedOr(rows);
}

/** What stands of one pack's review: each sample's latest save, and the feedback's. */
export async function readVoiceReview(
  tx: TenantQuery,
  clientId: string,
  packId: string,
): Promise<VoiceReview> {
  const samples = await tx.query<VoiceSampleReview>(
    `select distinct on (sample_id) sample_id as "sampleId", verdict, note, revision
       from public.voice_review_verdicts
      where business_id = $1 and client_id = $2::uuid and pack_id = $3::uuid
      order by sample_id, revision desc`,
    [tx.businessId, clientId, packId],
  );
  const [feedback] = await tx.query<VoiceFeedbackText & { readonly revision: number }>(
    `select what_works as "whatWorks", what_to_change as "whatToChange",
            other_notes as "otherNotes", revision
       from public.voice_review_feedback
      where business_id = $1 and client_id = $2::uuid and pack_id = $3::uuid
      order by revision desc limit 1`,
    [tx.businessId, clientId, packId],
  );
  return { samples, feedback: feedback ?? null };
}
