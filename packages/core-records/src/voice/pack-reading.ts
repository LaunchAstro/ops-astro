// SPDX-License-Identifier: AGPL-3.0-only
//
// Where a client's brand voice pack stands, and the latest one published (#4205), read in one
// statement. The caller asks who may read which client first; here another business's client
// and an id naming nothing are both undefined. A reader gets the pack's text and nothing of how
// it was made: no fingerprint, no submission, no publisher, no sample's sources and none of the
// settings a part's writer keeps in a block at its top.

import type { TenantQuery } from '../tenancy/database.ts';
import { VOICE_REFINEMENTS } from './review-shape.ts';
import { VOICE_PACK_PARTS, type VoicePackParts, type VoicePackSample } from './pack-shape.ts';

export type VoicePackStanding =
  'not_submitted' | 'awaiting_preparation' | 'ready_for_review' | 'being_refined' | 'finished';

export type VoicePackSampleRead = Pick<
  VoicePackSample,
  'id' | 'job' | 'channel' | 'audience' | 'text' | 'why'
>;

export interface VoicePackRead {
  readonly packId: string;
  readonly version: string;
  /** 0 for the first pack, then one more for each that followed. */
  readonly round: number;
  readonly publishedAt: string;
  readonly parts: VoicePackParts;
  readonly samples: readonly VoicePackSampleRead[];
}

export interface ClientVoicePack {
  readonly standing: VoicePackStanding;
  /** How many refined rounds the client may still ask for on the latest pack's release. */
  readonly refinementsLeft: number;
  /** The latest portrait of a finished pack, Markdown, or null (#4210). */
  readonly portrait: string | null;
  readonly pack: VoicePackRead | null;
}

/** The block between two `---` lines that opens a part: its writer's own settings. */
const SETTINGS = /^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/u;

/** That block at the top of a part, or nothing. */
export const partSettings = (part: string): string => SETTINGS.exec(part)?.[0] ?? '';

/** The parts as anyone but their writer reads them, without that block. */
export const readableParts = (parts: VoicePackParts): VoicePackParts =>
  Object.fromEntries(
    VOICE_PACK_PARTS.map(({ key }) => [key, (parts[key] ?? '').replace(SETTINGS, '')]),
  ) as VoicePackParts;

interface PackRow {
  readonly submitted: boolean;
  readonly asked: boolean;
  readonly finished: boolean;
  readonly requests: number;
  readonly portrait: string | null;
  readonly id: string | null;
  readonly version: string;
  readonly round: number;
  readonly at: string;
  readonly parts: VoicePackParts;
  readonly samples: readonly VoicePackSample[];
}

const STANDING = `select exists (select 1 from public.questionnaire_submissions s
                     where s.business_id = c.business_id and s.client_id = c.id
                       and s.form = 'brand_voice') as submitted,
            exists (select 1 from public.voice_review_requests q
                     where q.business_id = c.business_id and q.client_id = c.id
                       and q.pack_id = p.id) as asked,
            exists (select 1 from public.voice_review_finishes f
                     where f.business_id = c.business_id and f.client_id = c.id
                       and f.pack_id = p.id) as finished,
            (select count(*)::int from public.voice_review_requests q
               join public.brand_voice_packs k on k.business_id = q.business_id and k.id = q.pack_id
              where q.business_id = c.business_id and q.client_id = c.id
                and k.questionnaire_version = p.questionnaire_version) as requests,
            (select o.body from public.voice_pack_portraits o
              where o.business_id = c.business_id and o.client_id = c.id and o.pack_id = p.id
              order by o.written_at desc, o.id desc limit 1) as portrait,
            p.id::text as id, p.questionnaire_version as version, p.round,
            to_char(p.published_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at,
            p.parts, p.samples
       from public.clients c
       join public.records r on r.business_id = c.business_id and r.id = c.id and r.deleted_at is null
       join public.record_types t
         on t.business_id = r.business_id and t.id = r.record_type_id and t.key = 'client'
       left join lateral (
         select * from public.brand_voice_packs k
          where k.business_id = c.business_id and k.client_id = c.id
          order by k.published_at desc, k.id desc limit 1) p on true
      where c.business_id = $1 and c.id = $2::uuid`;

/** The client's latest pack and where it stands, or undefined for no client of this business. */
export async function readClientVoicePack(
  tx: TenantQuery,
  clientId: string,
): Promise<ClientVoicePack | undefined> {
  const [row] = await tx.query<PackRow>(STANDING, [tx.businessId, clientId]);
  if (row === undefined) return undefined;
  if (row.id === null)
    return {
      standing: row.submitted ? 'awaiting_preparation' : 'not_submitted',
      refinementsLeft: VOICE_REFINEMENTS,
      portrait: null,
      pack: null,
    };
  return {
    standing: row.finished ? 'finished' : row.asked ? 'being_refined' : 'ready_for_review',
    refinementsLeft: Math.max(0, VOICE_REFINEMENTS - row.requests),
    portrait: row.portrait,
    pack: {
      packId: row.id,
      version: row.version,
      round: row.round,
      publishedAt: row.at,
      parts: readableParts(row.parts),
      samples: row.samples.map(({ id, job, channel, audience, text, why }) => ({
        id,
        job,
        channel,
        audience,
        text,
        why,
      })),
    },
  };
}
