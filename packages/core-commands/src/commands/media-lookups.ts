// SPDX-License-Identifier: AGPL-3.0-only
//
// Where the door asks the media upload commands (#2123), spread into `prepare.ts`'s
// TARGET_LOOKUPS: the start at the task's client, as `review.open`; the rest at the client the
// asset's review was opened for, read through the asset's own review in this business. An id that
// resolves to nothing is asked of the business, so a foreign and a fabricated id answer alike.

import type { Scope, TenantQuery } from '../../../core-records/src/index.ts';

type Lookup = readonly [string, (tx: TenantQuery, id: string) => Promise<Scope | undefined>];

const holderOf =
  (sql: string) =>
  async (tx: TenantQuery, id: string): Promise<Scope | undefined> =>
    (await tx.query<Scope>(sql, [tx.businessId, id]))[0];

const ASSET_HOLDER = holderOf(
  `select case when c.party_id is null then 'business' else 'party' end as kind,
          c.party_id as id
     from public.review_media_assets a
     join public.reviews c on c.business_id = a.business_id and c.id = a.review_id
    where a.business_id = $1 and a.id = $2`,
);

export const MEDIA_TARGET_LOOKUPS: Readonly<
  Record<
    'media.upload_start' | 'media.upload_parts' | 'media.upload_complete' | 'media.upload_abandon',
    Lookup
  >
> = {
  'media.upload_start': [
    'taskId',
    holderOf(
      `select case when uuid_7 is null then 'business' else 'party' end as kind, uuid_7 as id
         from public.records where business_id = $1 and id = $2`,
    ),
  ],
  'media.upload_parts': ['assetId', ASSET_HOLDER],
  'media.upload_complete': ['assetId', ASSET_HOLDER],
  'media.upload_abandon': ['assetId', ASSET_HOLDER],
};
