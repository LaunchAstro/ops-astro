// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's own writes in `duplicate-kinds.ts`'s table (C60, #2316, #2209, #2642, #2644, #2715, #2736, #2748),
// spread into `DECLARED`, which is at its line cap. None is task content.

export const CLIENT_KINDS: Readonly<
  Record<string, { readonly carry: 'not carried'; readonly plant: string }>
> = {
  // #4239: a client's onboarding set going again.
  'onboarding.restart': { carry: 'not carried', plant: 'needs a stopped onboarding step task' },
  'reference.upload_start': { carry: 'not carried', plant: 'a private client reference' },
  'reference.upload_parts': { carry: 'not carried', plant: 'a private client reference' },
  'reference.upload_complete': { carry: 'not carried', plant: 'a private client reference' },
  'reference.annotate': { carry: 'not carried', plant: 'a private client reference' },
  'reference.remove': { carry: 'not carried', plant: 'a private client reference' },
  'reference.import': { carry: 'not carried', plant: 'client references from the voice app' },

  'client.set_privacy': { carry: 'not carried', plant: "a client's settings, not task content" },
  'client.bind_site': { carry: 'not carried', plant: "a client's site, not task content" },
  'client.archive': { carry: 'not carried', plant: 'a client set aside, not task content' },
  'client.unarchive': { carry: 'not carried', plant: 'a client brought back, not task content' },
  'client.set_ai_permission': {
    carry: 'not carried',
    plant: "a client's AI permission choice, not task content",
  },
  'client_login.invite': { carry: 'not carried', plant: "a client's invitation, not task content" },
  'client_login.resend': { carry: 'not carried', plant: "a client's invitation, not task content" },
  'client_login.revoke': { carry: 'not carried', plant: "a client's access, not task content" },
  'record.update': { carry: 'not carried', plant: "a client's facts, not task content" },
  'record.link': { carry: 'not carried', plant: "a client's contact back, not task content" },
  'record.unlink': { carry: 'not carried', plant: "a client's contact ended, not task content" },
  'record.set_main_contact': {
    carry: 'not carried',
    plant: "a client's main contact, not task content",
  },
  'questionnaire.answer': {
    carry: 'not carried',
    plant: "a client's brand voice answer, not task content",
  },
  'questionnaire.submit': {
    carry: 'not carried',
    plant: "a client's brand voice submission, not task content",
  },
  'questionnaire.upgrade': {
    carry: 'not carried',
    plant: "a client's brand voice answers moved to a later release, not task content",
  },
  'voice_pack.publish': {
    carry: 'not carried',
    plant: "a client's voice pack, not task content",
  },
  'voice_review.verdict': {
    carry: 'not carried',
    plant: "a client's grade of its voice pack, not task content",
  },
  'voice_review.request_refinement': {
    carry: 'not carried',
    plant: "a client's ask for a refined voice pack, not task content",
  },
  'voice_review.finish': {
    carry: 'not carried',
    plant: "a client's voice pack finished, not task content",
  },
  'voice_pack.portrait': {
    carry: 'not carried',
    plant: "a client's brand portrait, not task content",
  },
  'voice_pack.publish_page': {
    carry: 'not carried',
    plant: "a client's edited voice pack page published, not task content",
  },
  'voice_pack.mark_ready': {
    carry: 'not carried',
    plant: "a client's voice pack finished by the team, not task content",
  },
  'voice_review.feedback': {
    carry: 'not carried',
    plant: "a client's feedback on its voice pack, not task content",
  },
  // #3180 and #3078: a CSV import of client rows, and a client tag's name, neither task content.
  'client.import': {
    carry: 'not carried',
    plant: 'clients imported from a file, not task content',
  },
  'client_tag.rename': { carry: 'not carried', plant: "a client tag's name, not task content" },
  'client_tag.delete': { carry: 'not carried', plant: 'a client tag removed, not task content' },
  'questionnaire.import': {
    carry: 'not carried',
    plant: "a client's brand voice answers copied from the voice app, not task content",
  },
};
