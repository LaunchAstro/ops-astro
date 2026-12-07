// SPDX-License-Identifier: AGPL-3.0-only
//
// A Docs page's own address (#2581): the Docs screen with the page in its query,
// `/docs/?page=<id>`, so a reload or a pasted link opens that page. The server still
// checks `docs:read` and the business on every read of it.

import { pathTo } from '../../routes.ts';

/** The Docs screen open at one page. */
export const docsAt = (pageId: string): string =>
  `${pathTo('agency:docs')}?page=${encodeURIComponent(pageId)}`;

/** The page an address names in its query, or null when it names none. */
export function pageNamedIn(address: string | undefined): string | null {
  if (address === undefined) return null;
  const page = new URL(address, 'http://here').searchParams.get('page');
  return page === null || page === '' ? null : page;
}
