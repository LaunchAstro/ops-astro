// SPDX-License-Identifier: AGPL-3.0-only
//
// Where a lead came from, in one list (#3344): the words a website's form sends, as people read
// them. The intake writes the label on the new lead and the client's card draws it, so both say
// the same; the ones after them are for leads a person enters.

/** A form's own word for a source, and what people read. */
const ENQUIRY_SOURCES: Readonly<Record<string, string>> = {
  'google-ads': 'Google Ads',
  'meta-ads': 'Meta Ads',
  campaign: 'Campaign',
  'organic-search': 'Google search',
  referral: 'Referral',
  direct: 'Direct',
};

/** What the Source box offers; anything else may still be typed. */
export const LEAD_SOURCES: readonly string[] = [
  ...Object.values(ENQUIRY_SOURCES),
  'Pitch page',
  'Outbound',
  'Event',
];

/** A source as people read it; a word this list does not hold stays as it was sent. */
export const sourceLabel = (sent: string): string =>
  Object.hasOwn(ENQUIRY_SOURCES, sent) ? (ENQUIRY_SOURCES[sent] ?? sent) : sent;
