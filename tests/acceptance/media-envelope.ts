// SPDX-License-Identifier: AGPL-3.0-only
//
// The acceptance world's envelope: the real one, run with the media store stand-in as the
// deployment's (#2123), as `apps/api/server.ts` sets `ApiConfig.mediaStore`, so the media upload
// commands apply here. The shipped default, no store, is proven on the composed API
// (`tests/api/the-served-api-ships-media-uploads-off-and-limits-starts-across-processes.test.ts`).

import { executeCommand as envelope } from '../../packages/core-commands/src/commands/envelope.ts';
import { executeRead as read } from '../../packages/core-commands/src/reads/execute.ts';
import { withMediaStore, withMediaReadBack } from '../../packages/core-commands/src/index.ts';
import { mediaStoreDouble } from '../review/media-store-double.ts';

/** The stand-in every acceptance world's media commands reach. */
export const MEDIA_STORE: ReturnType<typeof mediaStoreDouble> = mediaStoreDouble(64);

export const executeCommand: typeof envelope = async (...call) =>
  await withMediaReadBack(
    MEDIA_STORE.readBack.bind(MEDIA_STORE),
    async () => await withMediaStore(MEDIA_STORE, async () => await envelope(...call)),
  );

export const executeRead: typeof read = async (...call) =>
  await withMediaStore(MEDIA_STORE, async () => await read(...call));
