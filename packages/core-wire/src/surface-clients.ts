// SPDX-License-Identifier: AGPL-3.0-only
//
// A client archived and brought back (#2209), spread into `COMMAND_SURFACE`
// in `surface.ts`. Both are the tracked actions `client archived` and `client
// unarchived` under `record:manage` on the business, never an agent's: an
// archive takes the client off every list and picker for everyone, so a grant
// held at one client does not reach it.

import type { CommandDeclaration } from './surface-declaration.ts';
import { declare } from './surface-builders.ts';

export const CLIENT_ARCHIVE_SURFACE: readonly CommandDeclaration[] = (
  ['client.archive', 'client.unarchive'] as const
).map((name) =>
  declare(name, 'manage', {
    collection: 'record',
    targetsExistingRecord: false,
    untargetedIdentifiers: ['clientId'],
  }),
);
