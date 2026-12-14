// SPDX-License-Identifier: AGPL-3.0-only
//
// The media upload commands' requests (U89, #2123), a member of `CommandRequest` (`requests.ts`).
// Every operand is checked by value in its handler (`media-commands.ts`).

import type { Envelope } from './request-envelope.ts';

export type MediaRequest =
  | ({ readonly command: 'media.store_read_back'; readonly hint: unknown } & Envelope)
  | ({
      readonly command: 'media.upload_start';
      readonly taskId: unknown;
      /** video, audio, image or pdf. */
      readonly kind: unknown;
      /** The declared media type, such as `video/mp4`. */
      readonly type: unknown;
      readonly byteCount: unknown;
      /** RFC 6381 codec name, or null for anything but video. */
      readonly codec: unknown;
      /** `sha256:` and the hex digest of the whole file. */
      readonly digest: unknown;
    } & Envelope)
  | ({
      readonly command: 'media.upload_parts';
      readonly assetId: unknown;
      /** How many part URLs to sign, 1 to 16. */
      readonly want: unknown;
    } & Envelope)
  | ({ readonly command: 'media.upload_complete'; readonly assetId: unknown } & Envelope)
  | ({ readonly command: 'media.upload_abandon'; readonly assetId: unknown } & Envelope);
