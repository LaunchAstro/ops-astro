// SPDX-License-Identifier: AGPL-3.0-only
// Session lists and public documents use account routes outside the named operations.
import { createHash } from 'node:crypto';
import type { SessionView } from '../../packages/core-commands/src/commands/account-sessions.ts';
import type { PublishedVersion } from '../../packages/core-records/src/operations/legal-documents.ts';
import { INSTALLATION_LEGAL_PREFIX, PUBLIC_PREFIX } from '../../packages/core-wire/src/paths.ts';

export const SESSIONS: readonly SessionView[] = [
  {
    sessionId: 'visual-current',
    current: true,
    firstSeenAt: '2026-09-25T22:00:00.000Z',
    lastSeenAt: '2026-09-26T00:00:00.000Z',
  },
  {
    sessionId: 'visual-other',
    current: false,
    firstSeenAt: '2026-09-25T19:00:00.000Z',
    lastSeenAt: '2026-09-25T21:30:00.000Z',
  },
];

type Published = Omit<PublishedVersion, 'publishedAt'> & { publishedAt: string };
const businessLegal = `${PUBLIC_PREFIX}alpha/legal/`;
const documents = ['privacy-policy', 'client-terms', 'data-handling'] as const;

/** A public read can ask for the latest publication or pin its version and digest. */
export function publishedLegal(path: string): { status: 200; json: Published } | undefined {
  const [pathname, query] = path.split('?');
  const document = documents.find(
    (name) => pathname === INSTALLATION_LEGAL_PREFIX + name || pathname === businessLegal + name,
  );
  if (document === undefined) return undefined;
  const owner = pathname === businessLegal + document ? 'Alpha' : 'this installation';
  const body = `Sample ${document.replace('-', ' ')} for ${owner}.`;
  const json = {
    document,
    version: '1.0',
    body,
    digest: createHash('sha256').update(body).digest('hex'),
    publishedAt: '2026-09-20T00:00:00.000Z',
  };
  const pin = new URLSearchParams(query);
  const pinned = pin.has('version') || pin.has('digest');
  if (pinned && (pin.get('version') !== json.version || pin.get('digest') !== json.digest))
    return undefined;
  return { status: 200, json };
}
