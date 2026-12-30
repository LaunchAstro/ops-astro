// SPDX-License-Identifier: AGPL-3.0-only
//
// The portrait of a client's finished voice pack (#4210; migration 20261229110400), written under
// the client's lock the caller holds. Only the latest pack takes one, and only once it is finished.
// Its quotes are held against the submission that pack was made from.

import { refuseCommand } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { portraitFault } from './portrait-shape.ts';
import { refusing, type Refused } from './store-refusals.ts';

const PACK_NOT_FOUND = refuseCommand(
  'NOT_FOUND',
  ['packId'],
  ['The client’s latest voice pack has another id. Read voice_pack.feedback for it.'],
);

const NOT_FINISHED = refuseCommand(
  'VOICE_PACK_NOT_FINISHED',
  ['packId'],
  ['Write the portrait after the voice pack’s review is finished.'],
);

export async function writePortrait(
  tx: TenantQuery,
  portrait: {
    readonly clientId: string;
    readonly packId: string;
    readonly body: unknown;
    readonly actorId: string;
    readonly operationId: string;
  },
): Promise<{ readonly ok: true } | Refused> {
  const [pack] = await tx.query<{
    readonly id: string;
    readonly answers: unknown;
    readonly finished: boolean;
  }>(
    `select p.id::text as id, s.answers,
            exists (select 1 from public.voice_review_finishes f
                     where f.business_id = $1 and f.client_id = $2::uuid and f.pack_id = p.id)
              as finished
       from public.brand_voice_packs p
       join public.questionnaire_submissions s
         on s.business_id = p.business_id and s.client_id = p.client_id and s.id = p.submission_id
      where p.business_id = $1 and p.client_id = $2::uuid
      order by p.published_at desc, p.id desc limit 1`,
    [tx.businessId, portrait.clientId],
  );
  if (pack === undefined || pack.id !== portrait.packId) return refusing(PACK_NOT_FOUND);
  if (!pack.finished) return refusing(NOT_FINISHED);
  const fault = portraitFault(portrait.body, pack.answers);
  if (fault !== undefined)
    return refusing(refuseCommand('FIELD_VALUE_INVALID', ['portrait'], [fault]));
  await tx.query(
    `insert into public.voice_pack_portraits
       (business_id, client_id, pack_id, body, written_by_actor_id, operation_id)
     values ($1, $2::uuid, $3::uuid, $4, $5, $6)`,
    [
      tx.businessId,
      portrait.clientId,
      portrait.packId,
      portrait.body,
      portrait.actorId,
      portrait.operationId,
    ],
  );
  return { ok: true };
}
