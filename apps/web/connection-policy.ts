// SPDX-License-Identifier: AGPL-3.0-only

import { mediaStoreSettings } from '../api/media-store.ts';
import { isRealtimeUrl } from '../api/live-realtime-settings.ts';

type Settings = Readonly<Record<string, string | undefined>>;

const invalid = () => new Error('GOTRUE_URL must name a secure sign-in URL or loopback server');

function signInOrigin(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw invalid();
  }
  if (
    (url.href !== raw && url.href !== `${raw}/`) ||
    /[\s;*?#]/u.test(raw) ||
    url.username !== '' ||
    url.password !== '' ||
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1'))
  )
    throw invalid();
  return url.origin;
}

/** Only deployment settings supply connection origins; the request supplies none. */
export function connectionPolicy(settings: Settings): string {
  const origins = new Set(["'self'", signInOrigin(settings['GOTRUE_URL'] ?? '')]);
  const realtime = settings['SUPABASE_REALTIME_URL'] ?? '';
  if (realtime !== '') {
    if (!isRealtimeUrl(realtime)) {
      throw new Error('SUPABASE_REALTIME_URL must name a secure Realtime URL');
    }
    origins.add(new URL(realtime).origin);
  }
  const media = mediaStoreSettings(settings);
  if (media.kind === 'invalid') throw new Error(media.problem);
  if (media.kind === 'readback') {
    for (const { origin } of media.custody.destinations) {
      // Custody admits bare origins; CSP must also refuse source-list syntax.
      if (/[\s;*?#]/u.test(origin)) {
        throw new Error('MEDIA_STORE_DESTINATIONS must name exact storage origins');
      }
      origins.add(new URL(origin).origin);
    }
  }
  return (
    "script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; " +
    `frame-ancestors 'none'; connect-src ${[...origins].join(' ')}`
  );
}
