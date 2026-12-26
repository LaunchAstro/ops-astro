// SPDX-License-Identifier: AGPL-3.0-only
//
// The upload limits (#2123, `QUOTAS.mediaUploads`), one pool for review media and client references
// (#3187), counted from the business's committed uploads themselves, not from a process's memory:
// every serving process and a restart count the same rows. The caller holds the business's chain
// lock (`judge`, after `standsAfterWaits`), so two starts in one business, from any processes, are
// counted one after the other. Only a committed start counts: a refused or rolled-back one leaves
// no row, and a replay runs no handler. Each row is timed when written (`insertAsset`, the default
// of `client_references.created_at`), and the count reads the clock after every wait.
//
// A media asset's row stays when it is abandoned. A reference's row goes when it is removed, so its
// charge moves to the removal's receipt in the transaction that deletes it (`UploadCharge`).

import type { MediaUploadLimits } from '../identity/quota.ts';
import type { TenantQuery } from '../tenancy/database.ts';

const DAY_MS = 86_400_000;

/**
 * What a removed reference's start still counts for, kept beside the removal's receipt as
 * `uploadCharge` and never shown to who removed it. The names are the counted columns'.
 */
export interface UploadCharge {
  readonly actor_id: string;
  readonly person_id: string;
  readonly declared_bytes: number;
  /** When the start's row was written, as an ISO instant. */
  readonly created_at: string;
}

/**
 * Every start of the business that may still count. The removals are found by their preparation,
 * the one audit row each removal writes first, under its own small index
 * (`reference_removal_preparation_identity`), so the count never walks the operations register. A
 * removal is prepared after its start, so one prepared before the span holds no charge inside it.
 */
const STARTS = `
  select created_by_actor_id as actor_id, created_by_person_id as person_id,
         declared_bytes, created_at
    from public.review_media_assets where business_id = $1
  union all
  select uploaded_by_actor_id, uploaded_by_person_id, declared_bytes, created_at
    from public.client_references where business_id = $1
  union all
  select charge.actor_id, charge.person_id, charge.declared_bytes, charge.created_at
    from public.audit_events prepared
    join public.operations removal
      on removal.business_id = prepared.business_id
     and removal.actor_id = prepared.actor_id
     and removal.operation_id = prepared.operation_id
     and removal.command = 'reference.remove' and removal.outcome = 'applied'
   cross join lateral jsonb_to_record(removal.result -> 'uploadCharge')
      as charge(actor_id uuid, person_id uuid, declared_bytes bigint, created_at timestamptz)
   where prepared.business_id = $1 and prepared.command = 'reference.remove_prepared'
     and prepared.occurred_at > clock_timestamp() - $6 * interval '1 millisecond'`;

const IN_WINDOW = `created_at > clock_timestamp() - $4 * interval '1 millisecond'`;
const LEFT = (filter: string, span: string): string =>
  `extract(epoch from min(created_at) filter (where ${filter})
     + ${span} * interval '1 millisecond' - clock_timestamp())::text`;
const HOLDER_FILTERS = {
  actor: `${IN_WINDOW} and actor_id = $2`,
  person: `${IN_WINDOW} and person_id = $3`,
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
       from (${STARTS}) as starts
      where created_at > clock_timestamp() - $6 * interval '1 millisecond'`,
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
