// SPDX-License-Identifier: AGPL-3.0-only
//
// The client and record rows of the command surface, spread into
// `COMMAND_SURFACE` in `surface.ts` where they stood (moved whole for that
// file's line cap, #2642).

import type { CommandDeclaration } from './surface-declaration.ts';
import { declare } from './surface-builders.ts';

const RECORD_WRITE = { collection: 'record', targetsExistingRecord: false } as const;

export const RECORD_SURFACE: readonly CommandDeclaration[] = [
  // C32: the client record, the tracked action `record created (client)`
  // under `record:write`, never an agent's. C41's one record-create command
  // takes it over (RC-13).
  declare('client.create', 'write', {
    collection: 'record',
    targetsExistingRecord: false,
    untargetedIdentifiers: [],
  }),
  // C41-A (RC-13): `record:write` business-wide; the start and a step result ask `task:write` too.
  declare('record.create', 'write', { ...RECORD_WRITE, untargetedIdentifiers: [] }),
  declare('onboarding.start', 'write', { ...RECORD_WRITE, untargetedIdentifiers: ['clientId'] }),
  declare('onboarding.step_result', 'write', {
    targetsExistingRecord: false,
    authorisedOn: 'target',
    untargetedIdentifiers: ['recordId'],
    agent: 'delegated',
  }),
];
