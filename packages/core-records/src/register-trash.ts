// SPDX-License-Identifier: AGPL-3.0-only
//
// The refusal register's bin rows (specification 14.3, #2345) and the client
// and tag archives' (#2209), split out of `register.ts` to keep it under the
// product file limit. `register.ts` spreads them last.

export const TRASH_ROWS = [
  {
    code: 'VOICE_NOT_SUBMITTED',
    status: 409,
    meaning: 'The questionnaire has no submitted snapshot for handoff',
    source: '#2744',
  },
  {
    code: 'VOICE_ANSWERS_CHANGED',
    status: 409,
    meaning: 'The live questionnaire differs from its submitted snapshot',
    source: '#2744',
  },
  // #2739: a voice pack published onto its client.
  {
    code: 'VOICE_PACK_SOURCE_CHANGED',
    status: 409,
    meaning: 'The answers or reference files changed after the voice pack was prepared',
    source: '#2739',
  },
  {
    code: 'VOICE_PACK_ROUND_NOT_OPEN',
    status: 409,
    meaning: 'The client has not asked for that round of the voice pack',
    source: '#2739',
  },
  {
    code: 'VOICE_PACK_ROUND_TAKEN',
    status: 409,
    meaning: 'That round of the client’s voice pack is already published',
    source: '#2739',
  },
  // #2740: a client's review of its voice pack.
  {
    code: 'VOICE_REVIEW_CLOSED',
    status: 409,
    meaning: 'That round of the voice pack no longer takes a review',
    source: '#2740',
  },
  // #4209: a refined round asked for, or the review finished.
  {
    code: 'VOICE_REVIEW_INCOMPLETE',
    status: 409,
    meaning: 'Not every sample of the voice pack has the verdict this needs',
    source: '#4209',
  },
  {
    code: 'VOICE_REVIEW_REQUESTED',
    status: 409,
    meaning: 'A refined round of the voice pack is asked for and not yet published',
    source: '#4209',
  },
  {
    code: 'VOICE_REVIEW_NO_ROUNDS_LEFT',
    status: 409,
    meaning: 'The client has asked for every refined round it may ask for',
    source: '#4209',
  },
  {
    code: 'VOICE_PACK_FINISHED',
    status: 409,
    meaning: 'The voice pack’s review is finished, and nothing follows it',
    source: '#4209',
  },
  // #4234: a voice pack's edited page published as the next round.
  {
    code: 'VOICE_PACK_PAGE_SHAPE',
    status: 409,
    meaning: 'The page’s headings no longer part it into the voice pack’s thirteen parts',
    source: '#4234',
  },
  {
    code: 'VOICE_PACK_PAGE_MOVED',
    status: 409,
    meaning: 'The voice pack’s page no longer lies in its client’s folder',
    source: '#4234',
  },
  {
    code: 'VOICE_PACK_PAGE_UNCHANGED',
    status: 409,
    meaning: 'The voice pack’s page says what the latest round says',
    source: '#4234',
  },
  // #4210: the portrait comes after the finish.
  {
    code: 'VOICE_PACK_NOT_FINISHED',
    status: 409,
    meaning: 'The voice pack’s review is not finished yet',
    source: '#4210',
  },
  {
    code: 'REFERENCE_READ_UNAVAILABLE',
    status: 501,
    meaning: 'The References manifest and signed download reader is not connected',
    source: '#2744',
  },
  {
    code: 'PARENT_TRASHED',
    status: 409,
    meaning: 'The parent is still in the trash, in the batch named',
    source: 'spec 14.3',
  },
  {
    code: 'ALREADY_TRASHED',
    status: 409,
    meaning: 'The subtree root is already in the trash',
    source: 'T1e, unregistered',
  },
  // `task.delete` is the bin under `decide`; work with history is closed instead.
  {
    code: 'TASK_NOT_DELETABLE',
    status: 409,
    meaning: 'The task or a subtask has money, run or client history, so it is closed instead',
    source: '#2345',
  },
  // #2351: an agent's request to delete, which a person confirms or keeps.
  {
    code: 'DELETE_REQUEST_PENDING',
    status: 409,
    meaning: 'The task already has an open request to delete it',
    source: '#2351',
  },
  {
    code: 'DELETE_REQUEST_NOT_PENDING',
    status: 409,
    meaning: 'The task has no open request to delete it: answered, or lapsed after seven days',
    source: '#2351',
  },
  // #2209: a client set aside and brought back.
  {
    code: 'CLIENT_HAS_OPEN_TASKS',
    status: 409,
    meaning: 'The client has open tasks, so it cannot be archived',
    source: '#2209',
  },
  {
    code: 'CLIENT_ALREADY_ARCHIVED',
    status: 409,
    meaning: 'The client is archived already',
    source: '#2209',
  },
  {
    code: 'CLIENT_NOT_ARCHIVED',
    status: 409,
    meaning: 'The client is not archived',
    source: '#2209',
  },
  // #2642: an archived client's record reads and does not change.
  {
    code: 'CLIENT_ARCHIVED',
    status: 409,
    meaning: 'The client is archived, so its record does not change',
    source: '#2642',
  },
  // #2715: a brand voice answer that is not valid for its question, named in the refusal.
  {
    code: 'VOICE_ANSWER_REFUSED',
    status: 422,
    meaning:
      'The answer is not valid for its brand voice question, or the question or version is unknown',
    source: '#2715',
  },
  // #2716: a brand voice submit before enough answers are given, the count named in the fix.
  {
    code: 'VOICE_NOT_READY',
    status: 409,
    meaning: 'Fewer brand voice questions are answered than a submit needs',
    source: '#2716',
  },
  // A brand voice upgrade naming a release that is not released, the version named in the fix.
  {
    code: 'VOICE_VERSION_UNKNOWN',
    status: 422,
    meaning: 'No questionnaire release has that version',
    source: '#2730',
  },
  // A brand voice upgrade that is not to a later release the client's answers reach.
  {
    code: 'VOICE_UPGRADE_REFUSED',
    status: 409,
    meaning: "The release is not a later one the client's answers can move to",
    source: '#2730',
  },
  // A voice app space copied onto a client that already has brand voice answers here.
  {
    code: 'VOICE_ALREADY_ANSWERED',
    status: 409,
    meaning: 'The client already has brand voice answers, so the voice app copy is refused',
    source: '#2725',
  },
  // A voice app space whose client an earlier copy already brought across.
  {
    code: 'VOICE_ALREADY_COPIED',
    status: 409,
    meaning: "An earlier copy already brought the client's voice app answers across",
    source: '#2849',
  },
  // #2644: a person reached through a client must be that client's contact.
  {
    code: 'CONTACT_NOT_OF_THIS_CLIENT',
    status: 404,
    meaning: 'The person is not a contact of the client the request names',
    source: '#2644',
  },
  // #2646: a service named on a client must be one of this business's.
  {
    code: 'SERVICE_NOT_FOUND',
    status: 404,
    meaning: 'The service is not a service of this business',
    source: '#2646',
  },
  {
    code: 'SERVICE_NAME_TAKEN',
    status: 409,
    meaning: 'The business already has a service of that name, in any letter case',
    source: '#2646',
  },
  // A tag named on a client must be one of this business's client tags.
  {
    code: 'CLIENT_TAG_NOT_FOUND',
    status: 404,
    meaning: 'The tag is not a client tag of this business',
    source: '#2928',
  },
  // #2209: a tag of the vocabulary set aside and brought back.
  {
    code: 'TAG_ARCHIVED',
    status: 409,
    meaning: 'The tag is archived; unarchive it to use it again',
    source: '#2209',
  },
  {
    code: 'TAG_NOT_ARCHIVED',
    status: 409,
    meaning: 'The tag is not archived',
    source: '#2209',
  },
] as const;
