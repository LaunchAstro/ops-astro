// SPDX-License-Identifier: AGPL-3.0-only

import { pathTo } from '../../routes.ts';

/** The page choice beside any client filter already in the Docs address. */
export function docsAt(pageId: string, address: string): string {
  const query = new URLSearchParams(address.split('#')[0]?.split('?')[1]);
  query.set('page', pageId);
  return `${pathTo('agency:docs')}?${query.toString()}`;
}

export function pageNamedIn(address: string): string | null {
  const query = new URLSearchParams(address.split('#')[0]?.split('?')[1]);
  return query.get('page') || null;
}
