// SPDX-License-Identifier: AGPL-3.0-only
//
// What follows a graded round of a voice pack (#4209; migration 20261229110300): the client asks
// for a refined one, at most three times for each questionnaire release, or the review is
// finished, by the client or by the team, once every sample sounds like the client. Each is one
// row, written under the client's lock the caller holds, the lock every grade and publish takes,
// so what is counted here is what stands when it commits.
//
// A request is open until a round names it. A finished pack stays finished: nothing after it is
// graded, asked for or published on that release.

import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { VOICE_REFINEMENTS, type VoiceVerdict } from './review-shape.ts';
import { openPackOf, type OpenPack } from './reviews.ts';
import { refusing, type Refused } from './store-refusals.ts';

const ALREADY_ASKED = refuseCommand(
  'VOICE_REVIEW_REQUESTED',
  [],
  ['The client has asked for a refined round, and it is not published yet.'],
);

const NONE_LEFT = refuseCommand(
  'VOICE_REVIEW_NO_ROUNDS_LEFT',
  [],
  [`All ${VOICE_REFINEMENTS} refined rounds have been asked for.`],
);

const incomplete = (fix: string): CommandRefusal =>
  refuseCommand('VOICE_REVIEW_INCOMPLETE', ['packId'], [fix]);

/** What one release's rounds stand at, for a publish and a request alike. */
export interface RoundsStanding {
  /** The latest round's number and its samples' ids, or null before the first. */
  readonly latest: { readonly round: number; readonly sampleIds: readonly string[] } | null;
  /** The request no round has answered yet. */
  readonly openRequestId: string | null;
  readonly requests: number;
  readonly finished: boolean;
}

export async function roundsStanding(
  tx: TenantQuery,
  clientId: string,
  version: string,
): Promise<RoundsStanding> {
  const [row] = await tx.query<RoundsStanding>(
    `with rounds as (
       select id, round, samples, request_id from public.brand_voice_packs
        where business_id = $1 and client_id = $2::uuid and questionnaire_version = $3
     ), asked as (
       select r.id, not exists (select 1 from rounds a where a.request_id = r.id) as open
         from public.voice_review_requests r join rounds p on p.id = r.pack_id
        where r.business_id = $1 and r.client_id = $2::uuid
     )
     select (select json_build_object('round', round, 'sampleIds',
                      (select json_agg(s ->> 'id') from jsonb_array_elements(samples) s))
               from rounds order by round desc limit 1) as latest,
            (select id::text from asked where open limit 1) as "openRequestId",
            (select count(*)::int from asked) as requests,
            exists (select 1 from public.voice_review_finishes f join rounds p on p.id = f.pack_id
                     where f.business_id = $1 and f.client_id = $2::uuid) as finished`,
    [tx.businessId, clientId, version],
  );
  return row ?? { latest: null, openRequestId: null, requests: 0, finished: false };
}

/** How many of the pack's samples have a verdict now, or that one. */
async function graded(
  tx: TenantQuery,
  clientId: string,
  pack: OpenPack,
  verdict?: VoiceVerdict,
): Promise<number> {
  const [row] = await tx.query<{ readonly n: number }>(
    `select count(*)::int as n from (
       select distinct on (sample_id) sample_id, verdict from public.voice_review_verdicts
        where business_id = $1 and client_id = $2::uuid and pack_id = $3::uuid
        order by sample_id, revision desc) v
      where v.verdict is not null and ($4::text is null or v.verdict = $4::text)`,
    [tx.businessId, clientId, pack.id, verdict ?? null],
  );
  return row?.n ?? 0;
}

interface Act {
  readonly clientId: string;
  readonly packId: string;
  readonly actorId: string;
  readonly operationId: string;
}

type Done = { readonly ok: true } | Refused;

/** A refined round asked for, on the latest pack once all its samples are graded. */
export async function requestRefinement(tx: TenantQuery, act: Act): Promise<Done> {
  const open = await openPackOf(tx, act.clientId, act.packId);
  if (!open.ok) return open;
  const { pack } = open;
  const standing = await roundsStanding(tx, act.clientId, pack.version);
  if (standing.openRequestId !== null) return refusing(ALREADY_ASKED);
  if (standing.requests >= VOICE_REFINEMENTS) return refusing(NONE_LEFT);
  const has = await graded(tx, act.clientId, pack);
  if (has < pack.sampleIds.length)
    return refusing(
      incomplete(`Grade every sample first: ${has} of ${pack.sampleIds.length} have a verdict.`),
    );
  await tx.query(
    `insert into public.voice_review_requests
       (business_id, client_id, pack_id, requested_by_actor_id, operation_id)
     values ($1, $2::uuid, $3::uuid, $4, $5)`,
    [tx.businessId, act.clientId, act.packId, act.actorId, act.operationId],
  );
  return { ok: true };
}

/**
 * The review finished on the latest pack, once every sample sounds like the client. The client may
 * finish instead of waiting for a round it asked for; the team may not finish over its request.
 */
export async function finishReview(
  tx: TenantQuery,
  act: Act & { readonly by: 'client' | 'team' },
): Promise<Done> {
  const open = await openPackOf(tx, act.clientId, act.packId, act.by === 'client');
  if (!open.ok) return open;
  const { pack } = open;
  if (act.by === 'team') {
    const { openRequestId } = await roundsStanding(tx, act.clientId, pack.version);
    if (openRequestId !== null) return refusing(ALREADY_ASKED);
  }
  const has = await graded(tx, act.clientId, pack, 'sounds_like_us');
  if (has < pack.sampleIds.length)
    return refusing(
      incomplete(
        `Every sample must have the verdict sounds_like_us: ${has} of ${pack.sampleIds.length} do.`,
      ),
    );
  await tx.query(
    `insert into public.voice_review_finishes
       (business_id, client_id, pack_id, finished_by, finished_by_actor_id, operation_id)
     values ($1, $2::uuid, $3::uuid, $4, $5, $6)`,
    [tx.businessId, act.clientId, act.packId, act.by, act.actorId, act.operationId],
  );
  return { ok: true };
}
