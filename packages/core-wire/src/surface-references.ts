// SPDX-License-Identifier: AGPL-3.0-only
import { declare, read } from './surface-builders.ts';
import type { CommandDeclaration } from './surface-declaration.ts';

/** What the four commands on a client's own files share: asked at the client the file is for. */
const CLIENT_FILE = {
  collection: 'questionnaire',
  targetsExistingRecord: false,
  authorisedOn: 'target',
} as const;

export const REFERENCE_SURFACE: readonly CommandDeclaration[] = [
  declare('reference.import', 'manage', {
    collection: 'questionnaire',
    targetsExistingRecord: false,
    untargetedIdentifiers: ['clientId'],
  }),
  // The read handlers check the requested client and uploader after the standing check.
  read('reference.list', 'questionnaire', { agent: 'delegated', authorisedOn: 'target' }),
  read('reference.sign_read', 'questionnaire', { authorisedOn: 'target' }),
  declare('reference.remove', 'manage', {
    collection: 'questionnaire',
    targetsExistingRecord: false,
    authorisedOn: 'self',
    untargetedIdentifiers: ['referenceId'],
  }),
  declare('reference.upload_start', 'write', {
    ...CLIENT_FILE,
    untargetedIdentifiers: ['clientId'],
  }),
  declare('reference.upload_complete', 'write', {
    ...CLIENT_FILE,
    untargetedIdentifiers: ['referenceId'],
  }),
  declare('reference.upload_parts', 'write', {
    ...CLIENT_FILE,
    audited: false,
    untargetedIdentifiers: ['referenceId'],
  }),
  declare('reference.annotate', 'write', {
    ...CLIENT_FILE,
    audited: false,
    untargetedIdentifiers: ['referenceId'],
  }),
];
