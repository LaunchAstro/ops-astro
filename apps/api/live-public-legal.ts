// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { sign } from 'hono/jwt';
import {
  PUBLIC_LEGAL_DOCUMENTS,
  readPublishedLegal,
  type Database,
  type LegalDocument,
} from '../../packages/core-records/src/index.ts';
import {
  LIVE_AUDIENCE,
  LIVE_ISSUER,
  LIVE_TOKEN_SECONDS,
  type LiveRealtimeOptions,
  type LiveToken,
} from './live-realtime.ts';

/** Public admission checks exactly the snapshot the unsigned public GET exposes. */
export async function mintPublicLegal(
  database: Database,
  live: LiveRealtimeOptions,
  businessId: string,
  document: string,
): Promise<LiveToken | undefined> {
  if (!PUBLIC_LEGAL_DOCUMENTS.includes(document as LegalDocument)) return undefined;
  const published = await database.withBusiness(
    businessId,
    async (tx) => await readPublishedLegal(tx, document as LegalDocument),
  );
  if (published === undefined) return undefined;
  const now = live.now?.() ?? Math.floor(Date.now() / 1000);
  const exp = now + LIVE_TOKEN_SECONDS;
  const topic = `public-legal:${businessId}:${document}`;
  const claims = {
    iss: LIVE_ISSUER,
    aud: LIVE_AUDIENCE,
    role: 'ops_astro_live_receiver',
    sub: randomUUID(),
    iat: now,
    exp,
    ops_live: { b: businessId, t: [topic], public: true },
  };
  return {
    token: await sign(claims, live.minting.key, 'ES256'),
    exp,
    url: live.minting.url,
    apiKey: live.minting.apiKey,
    topics: { legal: [topic] },
    refused: [],
  };
}
