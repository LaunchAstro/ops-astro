// SPDX-License-Identifier: AGPL-3.0-only
//
// The media upload commands' operands (U89, #2123), spread into `WRITE_OPERANDS` in
// `write-operands.ts`. Each is checked by value in its handler (`media-commands.ts`).

export const MEDIA_OPERANDS = {
  'media.store_read_back': { hint: 'any' },
  'media.upload_start': {
    taskId: 'any',
    kind: 'any',
    type: 'any',
    byteCount: 'any',
    codec: 'any',
    digest: 'any',
  },
  'media.upload_parts': { assetId: 'any', want: 'any' },
  'media.upload_complete': { assetId: 'any' },
  'media.upload_abandon': { assetId: 'any' },
} as const;
