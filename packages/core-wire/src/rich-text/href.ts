// SPDX-License-Identifier: AGPL-3.0-only
import { isInProductLink, PAGE_LINK_LIMIT } from '../page-link.ts';

const UNSAFE = /[\\\s\p{Cc}]/u;

export function allowedHref(address: string, audience: 'team' | 'client' = 'team'): boolean {
  if (!address || address.length > PAGE_LINK_LIMIT || UNSAFE.test(address)) return false;
  let decoded = address;
  for (;;) {
    let next: string;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      return false;
    }
    if (UNSAFE.test(next)) return false;
    if (next === decoded) break;
    decoded = next;
  }
  if (address.startsWith('/')) {
    return audience === 'team' && isInProductLink(address) && isInProductLink(decoded);
  }
  if (!/^(?:https:\/\/|mailto:)/iu.test(address)) return false;
  try {
    const url = new URL(address);
    return (
      (url.protocol === 'https:' && url.hostname.length > 0) ||
      (url.protocol === 'mailto:' && url.pathname.length > 0)
    );
  } catch {
    return false;
  }
}
