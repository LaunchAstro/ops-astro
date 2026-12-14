// SPDX-License-Identifier: AGPL-3.0-only
import { declare, read } from './surface-builders.ts';
import type { CommandDeclaration } from './surface-declaration.ts';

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
    collection: 'questionnaire',
    targetsExistingRecord: false,
    authorisedOn: 'target',
    untargetedIdentifiers: ['clientId'],
  }),
  declare('reference.upload_complete', 'write', {
    collection: 'questionnaire',
    targetsExistingRecord: false,
    authorisedOn: 'target',
    untargetedIdentifiers: ['referenceId'],
  }),
  declare('reference.upload_parts', 'write', {
    collection: 'questionnaire',
    audited: false,
    targetsExistingRecord: false,
    authorisedOn: 'target',
    untargetedIdentifiers: ['referenceId'],
  }),
  declare('reference.annotate', 'write', {
    collection: 'questionnaire',
    audited: false,
    targetsExistingRecord: false,
    authorisedOn: 'target',
    untargetedIdentifiers: ['referenceId'],
  }),
];
