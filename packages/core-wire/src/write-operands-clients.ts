// SPDX-License-Identifier: AGPL-3.0-only
//
// The client commands' operands, spread into `WRITE_OPERANDS` in `write-operands.ts` (split out
// with the archive commands, #2209, to keep that file under the product line limit).

export const CLIENT_OPERANDS = {
  'client.create': { name: 'any' },
  'client.archive': { clientId: 'id' },
  'client.unarchive': { clientId: 'id' },
  // #2642: the client record's id, its revision as read, and the fields to change.
  // `recordId` is checked by the handler, as `onboarding.step_result`'s is: absent is a
  // missing field, present and not a client record's id is NOT_FOUND.
  'record.update': { recordId: 'any', expectedRevision: 'any', fields: 'map' },
  'client.set_privacy': {
    clientId: 'id',
    modelEgress: 'any',
    providers: 'any',
    handlesHealth: 'any',
    noAgentEdits: 'any',
    requestedBy: 'any?',
    requestedOn: 'any?',
    requestLink: 'any?',
  },
  'client.bind_site': {
    clientId: 'id',
    repository: 'any',
    defaultBranch: 'any',
    project: 'any',
    pages: 'any',
  },
} as const;
