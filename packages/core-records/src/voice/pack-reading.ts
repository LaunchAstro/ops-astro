// SPDX-License-Identifier: AGPL-3.0-only
//
// Where a client's brand voice pack stands, and the latest one published (#4205), read in one
// statement. The caller asks who may read which client first; here another business's client
// and an id naming nothing are both undefined. A reader gets the pack's text and nothing of how
// it was made: no fingerprint, no submission, no publisher, no sample's sources and none of the
// settings a part's writer keeps in a block at its top.

import type { TenantQuery } from '../tenancy/database.ts';
import { VOICE_PACK_PARTS, type VoicePackParts, type VoicePackSample } from './pack-shape.ts';

export type VoicePackStanding = 'not_submitted' | 'awaiting_preparation' | 'ready_for_review';

export type VoicePackSampleRead = Pick<
  VoicePackSample,
  'id' | 'job' | 'channel' | 'audience' | 'text' | 'why'
>;

export interface VoicePackRead {
  readonly packId: string;
  readonly version: string;
  /** 0 for the first pack, 1 to 3 for a refined one. */
  readonly round: number;
  readonly publishedAt: string;
  readonly parts: VoicePackParts;
  readonly samples: readonly VoicePackSampleRead[];
}

export interface ClientVoicePack {
  readonly standing: VoicePackStanding;
  readonly pack: VoicePackRead | null;
}

/** The block between two `---` lines that opens a part: its writer's own settings. */
const SETTINGS = /^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/u;

/** The parts as anyone but their writer reads them, without that block. */
export const readableParts = (parts: VoicePackParts): VoicePackParts =>
  Object.fromEntries(
    VOICE_PACK_PARTS.map(({ key }) => [key, (parts[key] ?? '').replace(SETTINGS, '')]),
  ) as VoicePackParts;

interface PackRow {
  readonly submitted: boolean;
  readonly id: string | null;
  readonly version: string;
  readonly round: number;
  readonly at: string;
  readonly parts: VoicePackParts;
  readonly samples: readonly VoicePackSample[];
}

/** The client's latest pack and where it stands, or undefined for no client of this business. */
export async function readClientVoicePack(
  tx: TenantQuery,
  clientId: string,
): Promise<ClientVoicePack | undefined> {
  const [row] = await tx.query<PackRow>(
    `select exists (select 1 from public.questionnaire_submissions s
                     where s.business_id = c.business_id and s.client_id = c.id
                       and s.form = 'brand_voice') as submitted,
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
      where c.business_id = $1 and c.id = $2::uuid`,
    [tx.businessId, clientId],
  );
  if (row === undefined) return undefined;
  if (row.id === null)
    return { standing: row.submitted ? 'awaiting_preparation' : 'not_submitted', pack: null };
  return {
    standing: 'ready_for_review',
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
