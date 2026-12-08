// SPDX-License-Identifier: AGPL-3.0-only
//
// The media upload commands' refusals (#2123): fixed text only, so no key, upload id or other
// business's id reaches a refused caller.

import { REVIEW_RENDER_PRESET } from '../../../core-records/src/index.ts';
import type { MediaRefusal } from '../../../core-records/src/index.ts';
import { refuseCommand, type CommandRefusal } from './refusal.ts';

export const REFUSALS: Readonly<Record<MediaRefusal['code'], CommandRefusal>> = {
  NOT_FOUND: refuseCommand('NOT_FOUND', [], ['Name a task or upload you can see.']),
  CAMERA_ORIGINAL: refuseCommand(
    'CAMERA_ORIGINAL',
    ['codec'],
    [`This is a camera original. Export a ${REVIEW_RENDER_PRESET} and upload that.`],
  ),
  TYPE_UNSUPPORTED: refuseCommand(
    'TYPE_UNSUPPORTED',
    ['type'],
    ['Declare a type this kind of asset takes.'],
  ),
  TOO_LARGE_FOR_CLASS: refuseCommand(
    'TOO_LARGE_FOR_CLASS',
    ['byteCount'],
    ['This file is past the size limit for its kind; send a smaller render.'],
  ),
  UPLOAD_NOT_OPEN: refuseCommand('UPLOAD_NOT_OPEN', [], ['This upload is finished already.']),
  UPLOAD_INCOMPLETE: refuseCommand(
    'UPLOAD_INCOMPLETE',
    [],
    ['Send every part first; ask for the parts to see which are missing.'],
  ),
  UPLOAD_MISMATCH: refuseCommand(
    'UPLOAD_MISMATCH',
    [],
    ['The stored file is not the one declared. Abandon this upload and start again.'],
  ),
  UPLOAD_GONE: refuseCommand(
    'UPLOAD_GONE',
    [],
    ['The store no longer has this upload. Abandon it and start again.'],
  ),
  STORE_REFUSED: refuseCommand(
    'STORE_REFUSED',
    [],
    ['The media store did not answer; nothing was recorded. Send it again.'],
  ),
  STORE_ANSWER_REFUSED: refuseCommand(
    'STORE_ANSWER_REFUSED',
    [],
    ['The media store answered wrongly; nothing became a revision. Abandon it and start again.'],
  ),
};

export const STORE_OFF: CommandRefusal = refuseCommand(
  'MEDIA_STORE_OFF',
  [],
  ['This installation has no media store set up yet, so nothing can be uploaded.'],
);

export const HOLDER_WORDS: Readonly<
  Record<'actor' | 'person' | 'business' | 'businessBytes', string>
> = {
  actor: 'credential',
  person: 'person',
  business: 'business',
  businessBytes: 'business (bytes in a day)',
} as const;
