// SPDX-License-Identifier: AGPL-3.0-only
//
// The client commands' operands, spread into `WRITE_OPERANDS` in `write-operands.ts` (split out
// with the archive commands, #2209, to keep that file under the product line limit).

export const CLIENT_OPERANDS = {
  'client.import': { row: 'map', apply: 'flag?' },
  'client_tag.rename': { tagRecordId: 'id', name: 'any', expectedRevision: 'any' },
  'client_tag.delete': { tagRecordId: 'id', expectedRevision: 'any' },
  'reference.import': {
    clientId: 'id',
    phase: 'any',
    files: 'any',
    voiceReferenceIds: 'any',
    apply: 'any',
  },
  'reference.upload_start': {
    clientId: 'id',
    originalName: 'any',
    type: 'any',
    byteCount: 'any',
    digest: 'any',
  },
  'reference.upload_parts': { referenceId: 'id' },
  'reference.upload_complete': { referenceId: 'id' },
  'reference.remove': { referenceId: 'id' },
  'reference.annotate': { referenceId: 'id', field: 'any', value: 'any' },
  // A client's login: the client, and for a new login the contact it is for.
  'client_login.invite': { clientId: 'id', contactRecordId: 'id' },
  'client_login.resend': { clientId: 'id' },
  'client_login.revoke': { clientId: 'id' },
  'client.create': { name: 'any', lifecycle: 'any?' },
  'client.archive': { clientId: 'id' },
  'client.unarchive': { clientId: 'id' },
  // #2642: the client record's id, its revision as read, and the fields to change.
  // `recordId` is checked by the handler, as `onboarding.step_result`'s is: absent is a
  // missing field, present and not a client record's id is NOT_FOUND. #2644: or a contact's
  // person record, through the client named in `clientRecordId`.
  'record.update': {
    recordId: 'any',
    clientRecordId: 'id?',
    expectedRevision: 'any',
    fields: 'map',
  },
  // #2644: a client's contact links, the client record as `recordId`. #2646: or its service
  // links, the service as `serviceRecordId`; or its tags, the tag as `tagRecordId`. The
  // door takes exactly one of the three.
  'record.link': {
    recordId: 'id',
    contactRecordId: 'id?',
    serviceRecordId: 'id?',
    tagRecordId: 'id?',
    role: 'any?',
  },
  'record.unlink': {
    recordId: 'id',
    contactRecordId: 'id?',
    serviceRecordId: 'id?',
    tagRecordId: 'id?',
  },
  'record.set_main_contact': { recordId: 'id', contactRecordId: 'id' },
  // #2643: the client record's id (checked by the handler, as record.update's is), the outside
  // system and its id (null clears it).
  'record.set_external_id': { recordId: 'any', sourceSystem: 'any', sourceId: 'any' },
  // #2715: one brand voice answer; the version, code and value are checked by the store.
  // The form (brand voice unless `website_onboarding`) is checked by the handler.
  'questionnaire.answer': {
    clientId: 'id',
    form: 'any?',
    version: 'any',
    questionCode: 'any',
    value: 'any',
  },
  // #2716: the client's answers submitted, as they stand.
  'questionnaire.submit': { clientId: 'id', form: 'any?' },
  // The client's answers moved to a later release, named by its version.
  'questionnaire.upgrade': { clientId: 'id', toVersion: 'any' },
  // #2739: one round of a client's voice pack; every field is checked by the handler.
  'voice_pack.publish': {
    clientId: 'id',
    round: 'any',
    fingerprint: 'any',
    parts: 'any',
    samples: 'any',
  },
  // #2740: the client's own review of its voice pack; every field is checked by the handler.
  'voice_review.verdict': {
    clientId: 'id',
    packId: 'any',
    sampleId: 'any',
    verdict: 'any',
    note: 'any',
    expectedRevision: 'any',
  },
  'voice_review.feedback': {
    clientId: 'id',
    packId: 'any',
    whatWorks: 'any',
    whatToChange: 'any',
    otherNotes: 'any',
    expectedRevision: 'any',
  },
  // #4209: the pack is checked by the handler.
  'voice_review.request_refinement': { clientId: 'id', packId: 'any' },
  'voice_review.finish': { clientId: 'id', packId: 'any' },
  'voice_pack.mark_ready': { clientId: 'id', packId: 'any' },
  // #4234: the page, the version of it that was read and the pack it was read beside.
  'voice_pack.publish_page': { pageId: 'id', expectedVersion: 'any', packId: 'any' },
  // #4210: a finished pack's portrait; the pack and the text are checked by the handler.
  'voice_pack.portrait': { clientId: 'id', packId: 'any', portrait: 'any' },
  // One space of the voice app's export, its brand voice answers or its other sections; its shape
  // is checked by the handler, the rest by the store.
  'questionnaire.import': {
    clientId: 'id',
    spaceCode: 'any',
    version: 'any',
    answers: 'any',
    unmapped: 'any?',
    submittedAt: 'any',
    referenceCount: 'any',
    apply: 'flag?',
    website: 'any?',
    roadmap: 'any?',
    consents: 'any?',
    brandVoiceCodes: 'any?',
  },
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
  'client.set_ai_permission': { clientId: 'id', enabled: 'flag' },
  'client.bind_site': {
    clientId: 'id',
    repository: 'any',
    defaultBranch: 'any',
    project: 'any',
    pages: 'any',
  },
} as const;
