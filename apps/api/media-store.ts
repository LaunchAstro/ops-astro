// SPDX-License-Identifier: AGPL-3.0-only
import type { CustodyConfig } from '../../packages/core-custody/src/custody.ts';
import { parseDestinations } from '../../packages/core-custody/src/egress.ts';
import { custodyObjectStore } from '../../packages/core-custody/src/media-custody.ts';
import { startMediaCustody } from '../../packages/core-custody/src/media-process.ts';
import type { ObjectTransfers } from '../../packages/core-records/src/review/storage.ts';

export type MediaReadBack = ObjectTransfers['readBack'];
export type MediaStoreSettings =
  | { readonly kind: 'off' }
  | { readonly kind: 'invalid'; readonly problem: string }
  | { readonly kind: 'readback'; readonly ref: string; readonly custody: CustodyConfig };

const invalid = (problem: string): MediaStoreSettings => ({ kind: 'invalid', problem });

export function mediaStoreSettings(environment: NodeJS.ProcessEnv): MediaStoreSettings {
  const mode = environment['MEDIA_STORE'];
  if (mode === undefined || mode === 'off') return { kind: 'off' };
  if (mode === 'on') return invalid('MEDIA_STORE=on awaits the scan digest check; use readback');
  if (mode !== 'readback') return invalid('MEDIA_STORE must be off or readback');
  const ref = environment['MEDIA_STORE_CREDENTIAL'];
  if (ref === undefined || !/^[a-z][a-z0-9_]{0,62}$/u.test(ref))
    return invalid('MEDIA_STORE_CREDENTIAL must name a custody entry');
  const credentialsFile = environment['MEDIA_STORE_CREDENTIALS_FILE'];
  if (
    credentialsFile === undefined ||
    !credentialsFile.startsWith('/') ||
    credentialsFile.includes('\0')
  )
    return invalid('MEDIA_STORE_CREDENTIALS_FILE must name an absolute file path');
  let entries: unknown;
  try {
    entries = JSON.parse(environment['MEDIA_STORE_DESTINATIONS'] ?? 'null') as unknown;
  } catch {
    return invalid('MEDIA_STORE_DESTINATIONS must list the storage destination');
  }
  const parsed = parseDestinations(entries);
  if (!parsed.ok || parsed.destinations.size === 0)
    return invalid('MEDIA_STORE_DESTINATIONS must list valid storage destinations');
  const destinations = [...parsed.destinations.values()];
  if (
    destinations.some(({ origin }) => {
      const url = new URL(origin);
      return url.protocol !== 'https:' && !/^(?:127(?:\.\d{1,3}){3}|\[::1\])$/u.test(url.hostname);
    })
  )
    return invalid('MEDIA_STORE_DESTINATIONS requires https away from loopback');
  return { kind: 'readback', ref, custody: { credentialsFile, destinations } };
}

export interface StartedMediaStore {
  readonly readBack: MediaReadBack;
  stop(): Promise<void>;
}

/** Only the observation port leaves bootstrap; no upload port is installed in readback mode. */
export async function startMediaStore(
  settings: Extract<MediaStoreSettings, { kind: 'readback' }>,
): Promise<StartedMediaStore> {
  const custody = await startMediaCustody(settings.custody);
  const store = custodyObjectStore(custody, settings.ref, '');
  const observed = await store.readBack();
  if ('refused' in observed) {
    await custody.stop();
    throw new Error(
      'MEDIA_STORE readback requires a storage binding and an enabled unfiltered abort rule of 1 to 7 days',
    );
  }
  return { readBack: store.readBack, stop: custody.stop };
}
