// SPDX-License-Identifier: AGPL-3.0-only
//
// The client and record rows of the command surface, spread into
// `COMMAND_SURFACE` in `surface.ts` where they stood (moved whole for that
// file's line cap, #2642).

import type { CommandDeclaration } from './surface-declaration.ts';
import { declare, read } from './surface-builders.ts';
import { REFERENCE_SURFACE } from './surface-references.ts';
import { QUESTIONNAIRE_SURFACE } from './surface-questionnaire.ts';
import { CLIENT_LOGIN_SURFACE } from './surface-client-login.ts';
import { FORM_SURFACE } from './surface-forms.ts';

const RECORD_WRITE = { collection: 'record', targetsExistingRecord: false } as const;

/** A write asked of one client (party scope), an agent's only under its delegation. */
const CLIENT_TARGET = (untargetedIdentifiers: readonly string[]) =>
  ({
    ...RECORD_WRITE,
    authorisedOn: 'target',
    untargetedIdentifiers,
    agent: 'delegated',
  }) as const;

export const RECORD_SURFACE: readonly CommandDeclaration[] = [
  read('client.board', 'session', { authority: [] }),
  declare('client.import', 'write', {
    ...RECORD_WRITE,
    untargetedIdentifiers: [],
  }),
  // C32: the client record, the tracked action `record created (client)`
  // under `record:write`, never an agent's. C41's one record-create command
  // takes it over (RC-13).
  declare('client.create', 'write', {
    collection: 'record',
    targetsExistingRecord: false,
    untargetedIdentifiers: [],
  }),
  // C41-A (RC-13): `record:write` business-wide; the start and a step result ask `task:write` too.
  // #2644: a person, a contact of the client named in `clientRecordId`, is asked of that client
  // (party scope), and an agent reaches it only under a delegation minted for that client's
  // record; a body naming no client is asked of the business, as before, and never an agent's.
  declare('record.create', 'write', {
    ...RECORD_WRITE,
    authorisedOn: 'target',
    untargetedIdentifiers: ['clientRecordId'],
    agent: 'delegated',
  }),
  declare('onboarding.start', 'write', { ...RECORD_WRITE, untargetedIdentifiers: ['clientId'] }),
  declare('onboarding.step_result', 'write', {
    targetsExistingRecord: false,
    authorisedOn: 'target',
    untargetedIdentifiers: ['recordId'],
    agent: 'delegated',
  }),
  // #4239: restarting one that stopped, asked as a step's result is; a person's act, never an agent's.
  declare('onboarding.restart', 'write', {
    targetsExistingRecord: false,
    authorisedOn: 'target',
    untargetedIdentifiers: ['recordId'],
  }),
  // #4199: a client's onboarding, read under `task.todos`' key as its steps are tasks; never an agent's.
  read('onboarding.read', 'task'),
  // #2642: a client's facts, `record:write` asked of that client (party
  // scope), so a grant held at one client reaches that client alone. The
  // handler locks the client and its record and compares `expectedRevision`.
  // An agent reaches it only under a delegation minted for that client's
  // record, and never on a client with "no agent edits" on. #2644: a
  // contact's card, the person as `recordId`, is asked of the client named in
  // `clientRecordId`, and the person must be that client's contact.
  declare('record.update', 'write', CLIENT_TARGET(['recordId', 'clientRecordId'])),
  // #2644: a client's contact links, each asked of the client record (`recordId`), the
  // person (`contactRecordId`) that client's contact or, to link back, one it held before.
  // #2646: or its services, the service (`serviceRecordId`) one of this business's. Or
  // its tags, the tag (`tagRecordId`) one of this business's client tags.
  declare(
    'record.link',
    'write',
    CLIENT_TARGET(['recordId', 'contactRecordId', 'serviceRecordId', 'tagRecordId']),
  ),
  declare(
    'record.unlink',
    'write',
    CLIENT_TARGET(['recordId', 'contactRecordId', 'serviceRecordId', 'tagRecordId']),
  ),
  declare('record.set_main_contact', 'write', CLIENT_TARGET(['recordId', 'contactRecordId'])),
  // #2642: a client's record in its type's layout, for a caller whose grants
  // reach that client (as `client.list` answers), never an agent's. Like
  // `client.list` it asks no one collection at the door (`holds-any-grant`).
  read('record.get', 'session', { authority: [] }),
  // #2715: a client's brand voice answers, asked at that client.
  ...QUESTIONNAIRE_SURFACE,
  ...REFERENCE_SURFACE,
  // A client's login to its questionnaire, under `access:share` at that client.
  ...CLIENT_LOGIN_SURFACE,
  // #3342: a client's enquiries, by the reach `record.get` asks, never an agent's.
  read('enquiry.list', 'session', { authority: [] }),
  // #4204: forms made in the app and shown on a website, under `settings`.
  ...FORM_SURFACE,
  // #2703: the business's services by name, the list a client's card picks
  // from, asked as `client.list` is (`holds-any-grant`), never an agent's.
  read('service.list', 'session', { authority: [] }),
  // The business's client tags by name, the list a client's tag box
  // offers, asked as `service.list` is (`holds-any-grant`), never an agent's.
  read('client_tag.list', 'session', { authority: [] }),
  ...(['client_tag.rename', 'client_tag.delete'] as const).map((name) =>
    declare(name, 'write', { ...RECORD_WRITE, untargetedIdentifiers: ['tagRecordId'] }),
  ),
  // #2643: a client's Xero ContactID pasted, replaced or cleared, the tracked
  // action `billing mapping changed (client, contact)` under `billing:manage`
  // asked of that client (party scope), with the money step-up. Never an
  // agent's: no agent holds a money key or `manage` (CAPABILITY-SLICES).
  declare('record.set_external_id', 'manage', {
    collection: 'billing',
    targetsExistingRecord: false,
    authorisedOn: 'target',
    untargetedIdentifiers: ['recordId'],
  }),
];
