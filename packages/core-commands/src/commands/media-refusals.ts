// SPDX-License-Identifier: AGPL-3.0-only
//
// The media upload commands' refusals (#2123): fixed text only, so no key, upload id or other
// business's id reaches a refused caller.

import { REVIEW_RENDER_PRESET } from '../../../core-records/src/index.ts';
import type { MediaRefusal, MediaUploadOver } from '../../../core-records/src/index.ts';
import { refuseCommand, type CommandRefusal } from './refusal.ts';

type Code = MediaRefusal['code'];

/** Each records refusal's one line, and the operand it names where it names one. */
const WORDS: { readonly [C in Code]: readonly [fix: string, name?: string] } = {
  NOT_FOUND: ['Name a task or upload you can see.'],
  CAMERA_ORIGINAL: [
    `This is a camera original. Export a ${REVIEW_RENDER_PRESET} and upload that.`,
    'codec',
  ],
  TYPE_UNSUPPORTED: ['Declare a type this kind of asset takes.', 'type'],
  TOO_LARGE_FOR_CLASS: [
    'This file is past the size limit for its kind; send a smaller render.',
    'byteCount',
  ],
  UPLOAD_NOT_OPEN: ['This upload is finished already.'],
  UPLOAD_INCOMPLETE: ['Send every part first; ask for the parts to see which are missing.'],
  UPLOAD_MISMATCH: [
    'The stored file is not the one declared. Abandon this upload and start again.',
  ],
  UPLOAD_UNVERIFIED: ['The stored file has no verified checksum. No version was recorded.'],
  UPLOAD_GONE: ['The store no longer has this upload. Abandon it and start again.'],
  STORE_REFUSED: ['The media store did not answer; nothing was recorded. Send it again.'],
  STORE_ANSWER_REFUSED: [
    'The media store answered wrongly; nothing became a revision. Abandon it and start again.',
  ],
};

export const REFUSALS: { readonly [C in Code]: CommandRefusal } = Object.fromEntries(
  (Object.entries(WORDS) as [Code, readonly [string, string?]][]).map(([code, [fix, name]]) => [
    code,
    refuseCommand(code, name === undefined ? [] : [name], [fix]),
  ]),
) as { readonly [C in Code]: CommandRefusal };

export const STORE_OFF: CommandRefusal = refuseCommand(
  'MEDIA_STORE_OFF',
  [],
  ['This installation has no media store set up yet, so nothing can be uploaded.'],
);

/** A start past an upload limit. The caller's own limits say when to send again, a business's never. */
export const uploadLimitRefusal = (over: MediaUploadOver): CommandRefusal =>
  refuseCommand(
    'QUOTA_EXCEEDED',
    ['mediaUploads', over.holder],
    [
      'waitSeconds' in over
        ? `Too many media uploads started for this ${over.holder === 'actor' ? 'credential' : 'person'}; send again in ${String(over.waitSeconds)} seconds.`
        : 'This business has reached its upload limit for now; start a new upload later.',
    ],
  );
