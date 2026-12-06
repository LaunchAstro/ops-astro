// SPDX-License-Identifier: AGPL-3.0-only
//
// The review read's media part (#2039): a media review's completed assets, by the revision
// each is, as whether it can play and why not. The caller reads inside its own covered
// transaction (`review-reads.ts`), so this filters by business and review only.

import type { TenantQuery } from '../tenancy/database.ts';
import type { MediaKind } from './media.ts';
import type { ContractRefusal } from './upload-contract.ts';
import type { MediaProbe } from './mp4-probe.ts';

/** A media revision's asset (#2039): whether it can play, and why not when it cannot. */
export interface MediaView {
  readonly assetId: string;
  readonly kind: MediaKind;
  readonly playable: boolean;
  readonly why: 'quarantined' | 'scan_failed' | ContractRefusal | null;
  readonly probe: MediaProbe | null;
}

interface MediaRow {
  readonly id: string;
  readonly revision_id: string;
  readonly kind: MediaKind;
  readonly refusal: ContractRefusal | null;
  readonly scan_state: 'quarantined' | 'passed' | 'failed' | null;
  readonly probe_codec: string | null;
  readonly probe_fps_num: string;
  readonly probe_fps_den: string;
  readonly probe_timecode: string;
  readonly probe_duration: string;
  readonly probe_timescale: string;
}

const WHY_NOT = { quarantined: 'quarantined', failed: 'scan_failed', passed: null } as const;

/** A completed asset as the read says it: playable once passed, else why not. */
const mediaViewOf = (row: MediaRow): MediaView => ({
  assetId: row.id,
  kind: row.kind,
  playable: row.scan_state === 'passed',
  why: row.refusal ?? (row.scan_state === null ? null : WHY_NOT[row.scan_state]),
  // The probe's columns are all set or none (`review_media_assets_probe_whole`).
  probe:
    row.probe_codec === null
      ? null
      : {
          codec: row.probe_codec,
          fps: { num: Number(row.probe_fps_num), den: Number(row.probe_fps_den) },
          startTimecode: row.probe_timecode,
          duration: Number(row.probe_duration),
          timescale: Number(row.probe_timescale),
        },
});

/** Each completed asset of a media review, by the revision it is. */
export async function mediaOf(
  tx: TenantQuery,
  reviewId: string,
): Promise<ReadonlyMap<string, MediaView>> {
  const rows = await tx.query<MediaRow>(
    `select id, revision_id, kind, refusal, scan_state, probe_codec, probe_fps_num::text,
            probe_fps_den::text, probe_timecode, probe_duration::text, probe_timescale::text
       from public.review_media_assets
      where business_id = $1 and review_id = $2 and state = 'completed'`,
    [tx.businessId, reviewId],
  );
  return new Map(rows.map((row) => [row.revision_id, mediaViewOf(row)]));
}
