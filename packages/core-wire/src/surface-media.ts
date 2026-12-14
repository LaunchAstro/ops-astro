// SPDX-License-Identifier: AGPL-3.0-only
//
// The media upload commands' rows (U89, #2123), spread into `COMMAND_SURFACE`; their operands are
// `write-operands-media.ts`. Uploads need `review:write` at the review's holder: the start's is the
// task's client (or the business for a task with none), as `review.open` asks it; the others' is
// the client the asset's review was opened for (`media-lookups.ts`). A person's alone: the agent
// path judges its standing only after the work, and an upload's store effect cannot be rolled
// back, so agent reach waits for a judgement before the store (#2774).
// Storage read-back is a business setting, separately admitted by `settings:manage`.

import type { CommandDeclaration } from './surface-declaration.ts';
import { declare } from './surface-builders.ts';

const AT_THE_REVIEW = {
  collection: 'review',
  targetsExistingRecord: false,
  authorisedOn: 'target',
} as const;

export const MEDIA_SURFACE: readonly CommandDeclaration[] = [
  declare('media.store_read_back', 'manage', {
    collection: 'settings',
    targetsExistingRecord: false,
    untargetedIdentifiers: [],
  }),
  declare('media.upload_start', 'write', { ...AT_THE_REVIEW, untargetedIdentifiers: ['taskId'] }),
  declare('media.upload_parts', 'write', { ...AT_THE_REVIEW, untargetedIdentifiers: ['assetId'] }),
  declare('media.upload_complete', 'write', {
    ...AT_THE_REVIEW,
    untargetedIdentifiers: ['assetId'],
  }),
  declare('media.upload_abandon', 'write', {
    ...AT_THE_REVIEW,
    untargetedIdentifiers: ['assetId'],
  }),
];
