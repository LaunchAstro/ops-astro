// SPDX-License-Identifier: AGPL-3.0-only
//
// S0-5: the media upload commands' data effects (U89, #2123), spread into `COMMAND_EFFECTS`. Each
// takes client media in or acts on it at the media store for a client, so each is `client-data`.
// The first-client gate refuses the start, the parts and the completion while readiness is false;
// the abandon is a stop control (`STOP_CONTROLS`), so a shut gate never keeps a person from
// stopping an upload or removing what it left.

import type { MediaCommandName } from './surface-media-names.ts';
import { client, type DataEffects } from './data-effects-types.ts';

const STORE = { provider: 'media-store', forClient: true } as const;

const acting = (writes: DataEffects['writes'], intake: DataEffects['intake']): DataEffects => ({
  writes,
  intake,
  outside: [STORE],
  access: false,
});

export const MEDIA_EFFECTS: { readonly [Name in MediaCommandName]: DataEffects } = {
  'media.upload_start': acting(client('reviews', 'review_media_assets'), ['upload']),
  // It writes no row: it signs URLs that put client bytes in the store.
  'media.upload_parts': acting([], ['upload']),
  'media.upload_complete': acting(client('review_media_assets', 'review_revisions', 'reviews'), [
    'upload',
  ]),
  'media.upload_abandon': acting(client('review_media_assets'), []),
};
