// SPDX-License-Identifier: AGPL-3.0-only
//
// Where the door asks the media upload commands (#2123), spread into `prepare.ts`'s
// TARGET_LOOKUPS: the start at the task's client, as `review.open`; the rest at the client the
// asset's review was opened for, read through the asset's own review in this business. An id that
// resolves to nothing is asked of the business, so a foreign and a fabricated id answer alike.

import { holderOf, TASK_HOLDER, type Lookup } from './review-lookups.ts';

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
  'media.upload_start': ['taskId', TASK_HOLDER],
  'media.upload_parts': ['assetId', ASSET_HOLDER],
  'media.upload_complete': ['assetId', ASSET_HOLDER],
  'media.upload_abandon': ['assetId', ASSET_HOLDER],
};
