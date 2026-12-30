// SPDX-License-Identifier: AGPL-3.0-only
//
// Every round of a client's voice pack with the client's review of it (#4209), for the operator who
// writes the next one, read in one statement. The caller asks who may read which client first;
// here another business's client and an id naming nothing are both undefined.

import type { TenantQuery } from '../tenancy/database.ts';
import type { VoiceReview } from './review-shape.ts';
import { clientOf } from './voice-records.ts';

export interface VoiceRoundReview extends VoiceReview {
  readonly packId: string;
  readonly version: string;
  readonly round: number;
  readonly publishedAt: string;
  /** When the client asked for a refined round after this one, or null. */
  readonly requestedAt: string | null;
  /** Whether the client asked for this round; false for the first and for one of our own. */
  readonly asked: boolean;
  readonly finished: { readonly at: string; readonly by: 'client' | 'team' } | null;
}

const at = (column: string): string =>
  `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** The rounds, the latest first. */
export async function readVoiceRounds(
  tx: TenantQuery,
  clientId: string,
): Promise<readonly VoiceRoundReview[] | undefined> {
  if ((await clientOf(tx, clientId, false)) === undefined) return undefined;
  return await tx.query<VoiceRoundReview>(
    `select p.id::text as "packId", p.questionnaire_version as version, p.round,
            ${at('p.published_at')} as "publishedAt", ${at('r.requested_at')} as "requestedAt",
            p.request_id is not null as asked,
            case when f.id is null then null
                 else json_build_object('at', ${at('f.finished_at')}, 'by', f.finished_by)
             end as finished,
            coalesce((select json_agg(json_build_object('sampleId', v.sample_id, 'verdict',
                               v.verdict, 'note', v.note, 'revision', v.revision)
                               order by v.sample_id)
                        from (select distinct on (sample_id) * from public.voice_review_verdicts
                               where business_id = $1 and client_id = $2::uuid and pack_id = p.id
                               order by sample_id, revision desc) v), '[]'::json) as samples,
            (select json_build_object('whatWorks', b.what_works, 'whatToChange', b.what_to_change,
                      'otherNotes', b.other_notes, 'revision', b.revision)
               from public.voice_review_feedback b
              where b.business_id = $1 and b.client_id = $2::uuid and b.pack_id = p.id
              order by b.revision desc limit 1) as feedback
       from public.brand_voice_packs p
       left join public.voice_review_requests r
         on r.business_id = p.business_id and r.client_id = p.client_id and r.pack_id = p.id
       left join public.voice_review_finishes f
         on f.business_id = p.business_id and f.client_id = p.client_id and f.pack_id = p.id
      where p.business_id = $1 and p.client_id = $2::uuid
      order by p.published_at desc, p.id desc`,
    [tx.businessId, clientId],
  );
}
