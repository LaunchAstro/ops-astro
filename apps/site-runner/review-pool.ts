// SPDX-License-Identifier: AGPL-3.0-only
//
// The fence's pool for one review capture (#2018, C35; `docs/local/SITE-RUNNER.md`, "Review
// captures"), kept apart from `review-captures.ts` under its line cap. The agency's own pages
// come from the settings (`reviewPool`); for a review of a client's page, the pool is read after
// the claim: that page while the client's site binds it, and the installation's closed reviews
// of the pool the fence runs now (`poolFor`). Nothing is kept between captures. A pool that
// could not be read fails the pass (`PoolUnread`).

import {
  CAPTURE_POOL_VERSION,
  type CapturePool,
} from '../../packages/core-connectors/src/index.ts';
import type { BusinessId, Database } from '../../packages/core-records/src/index.ts';
import type { ConfiguredSite } from './configured.ts';

/** The pool's reviews or bound page could not be read: the pass fails, nothing is fetched. */
export type PoolUnread = Error & { readonly code: 'POOL_UNREAD' };

export const poolUnread = (): PoolUnread =>
  Object.assign(new Error('the capture pool could not be read'), {
    name: 'PoolUnread',
    code: 'POOL_UNREAD' as const,
  });

/**
 * The agency's own part of the fence's pool for review captures: the configured site's pages
 * when that site is the business's own, and nothing when it is a client's. A client's page is
 * added for its own capture only (`poolFor`).
 */
export const reviewPool = (site: ConfiguredSite, business: string): CapturePool => ({
  agencyPages: site.holder === business ? site.pages.map((page) => page.pageUrl) : [],
  otherPages: [],
  closedPoolReviews: [],
});

/** The page a capture is asked of, and its client, or null for the business's own page. */
export interface PoolPage {
  readonly pageUrl: string;
  readonly path: string;
  readonly partyId: string | null;
}

/**
 * The fence's pool for this capture, read now: for a client's page, that page alone while the
 * client's site binds it, and the identities of the closed reviews of the pool the fence runs.
 * Undefined when they could not be read.
 */
export async function poolFor(
  db: Database,
  business: BusinessId,
  agencyPages: CapturePool['agencyPages'],
  asked: PoolPage,
): Promise<CapturePool | undefined> {
  if (asked.partyId === null) return { agencyPages, otherPages: [], closedPoolReviews: [] };
  const read = await db
    .withBusiness(business, async (tx) => {
      const [row] = await tx.query<{
        readonly reviews: readonly string[];
        readonly bound: boolean;
      }>(
        `select array(select r.review from ops.capture_pool_reviews r
                       where r.pool_version = $1 order by r.review) as reviews,
                exists(select 1 from public.party_site_pages p
                        where p.business_id = $2 and p.holder = $3 and p.page_url = $4
                          and p.path = $5) as bound`,
        [CAPTURE_POOL_VERSION, tx.businessId, asked.partyId, asked.pageUrl, asked.path],
      );
      return row;
    })
    .catch(() => null);
  if (read === null || read === undefined || !Array.isArray(read.reviews)) return undefined;
  const otherPages = read.bound === true ? [asked.pageUrl] : [];
  return { agencyPages, otherPages, closedPoolReviews: read.reviews };
}
