// SPDX-License-Identifier: AGPL-3.0-only
//
// The media upload limits (#2123, `QUOTAS.mediaUploads`), counted from the business's committed
// uploads themselves, not from a process's memory: every serving process and a restart count the
// same rows. The caller holds the business's chain lock (`judge`, after `standsAfterWaits`), so
// two starts in one business, from any processes, are counted one after the other. Only a
// committed start counts: a refused or rolled-back one leaves no row, and a replay runs no handler.
// Each row is timed when written (`insertAsset`), and the count reads the clock after every wait.

import type { MediaUploadLimits } from '../identity/quota.ts';
import type { TenantQuery } from '../tenancy/database.ts';

const DAY_MS = 86_400_000;

const IN_WINDOW = `created_at > clock_timestamp() - $4 * interval '1 millisecond'`;
const LEFT = (filter: string, span: string): string =>
  `extract(epoch from min(created_at) filter (where ${filter})
     + ${span} * interval '1 millisecond' - clock_timestamp())::text`;
const HOLDER_FILTERS = {
  actor: `${IN_WINDOW} and created_by_actor_id = $2`,
  person: `${IN_WINDOW} and created_by_person_id = $3`,
  business: IN_WINDOW,
} as const;
const HOLDER_COLUMNS = Object.entries(HOLDER_FILTERS)
  .map(
    ([holder, filter]) =>
      `count(*) filter (where ${filter})::text as ${holder}, ${LEFT(filter, '$4')} as ${holder}_left`,
  )
  .join(', ');
const IN_DAY = `created_at > clock_timestamp() - $5 * interval '1 millisecond'`;
const BYTES_COLUMNS = `coalesce(sum(declared_bytes) filter (where ${IN_DAY}), 0)::text as bytes, ${LEFT(IN_DAY, '$5')} as bytes_left`;

export type MediaUploadHolder = 'actor' | 'person' | 'business' | 'businessBytes';

/** The first limit a new start of `byteCount` would pass, and the seconds until it would not. */
export async function mediaUploadOver(
  tx: TenantQuery,
  who: { readonly actorId: string; readonly personId: string },
  byteCount: number,
  limits: MediaUploadLimits,
): Promise<{ readonly holder: MediaUploadHolder; readonly waitSeconds: number } | undefined> {
  // Each holder's count in the window, and when its oldest leaves it; the business's bytes in a day.
  const [row] = await tx.query<Record<string, string | null>>(
    `select ${HOLDER_COLUMNS}, ${BYTES_COLUMNS}
       from public.review_media_assets
      where business_id = $1 and created_at > clock_timestamp() - $6 * interval '1 millisecond'`,
    [
      tx.businessId,
      who.actorId,
      who.personId,
      limits.windowMs,
      DAY_MS,
      Math.max(limits.windowMs, DAY_MS),
    ],
  );
  const read = (name: string): number => Number(row?.[name] ?? 0);
  const wait = (name: string): number => Math.max(1, Math.ceil(read(name)));
  for (const holder of ['actor', 'person', 'business'] as const) {
    if (read(holder) >= limits[holder]) return { holder, waitSeconds: wait(`${holder}_left`) };
  }
  if (read('bytes') + byteCount > limits.businessBytesPerDay)
    return { holder: 'businessBytes', waitSeconds: wait('bytes_left') };
  return undefined;
}
