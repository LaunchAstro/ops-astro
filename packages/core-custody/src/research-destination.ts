// SPDX-License-Identifier: AGPL-3.0-only
import type { Destination } from './destination.ts';
import { parseExtras, type Extras } from './egress-routes.ts';
import { BRAVE_WEB_PATH, BRAVE_CONTEXT_PATH } from './brave-answer.ts';

/** Only custody reaches Brave. A fake replaces this origin in a test's own configuration. */
export function researchDestination(): Destination {
  return {
    key: 'brave',
    origin: 'https://api.search.brave.com',
    post: false,
    headers: { accept: 'application/json' },
    routes: [
      { method: 'GET', template: BRAVE_WEB_PATH, fields: {} },
      { method: 'GET', template: BRAVE_CONTEXT_PATH, fields: {} },
    ],
  };
}

/** Research credentials never gain another host or an unfiltered route at configuration load. */
export function researchDestinationValid(destination: Destination): boolean {
  if (destination.key !== 'brave') return true;
  const url = new URL(destination.origin);
  const fake = url.protocol === 'http:' && url.hostname === '127.0.0.1';
  if (destination.origin !== 'https://api.search.brave.com' && !fake) return false;
  return (
    destination.post === false &&
    destination.posts === undefined &&
    destination.stream === undefined &&
    JSON.stringify(destination.headers) === JSON.stringify({ accept: 'application/json' }) &&
    destination.routes?.length === 2 &&
    [BRAVE_WEB_PATH, BRAVE_CONTEXT_PATH].every((template) =>
      destination.routes?.some(
        (route) =>
          'template' in route &&
          route.method === 'GET' &&
          route.template === template &&
          Object.keys(route.fields).length === 0,
      ),
    )
  );
}

export function researchExtras(entry: Readonly<Record<string, unknown>>): Extras | undefined {
  const extras = parseExtras(entry);
  if (extras === undefined || entry['key'] !== 'brave') return extras;
  if (
    typeof entry['origin'] !== 'string' ||
    !researchDestinationValid({ key: 'brave', origin: entry['origin'], ...extras })
  )
    return undefined;
  return extras;
}
