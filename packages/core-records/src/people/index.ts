// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's contacts and the person type (#2644), as one export for the
// command layer.

export { PERSON_FIELDS, PERSON_TYPE_KEY } from './person-type.ts';
export {
  checkLines,
  CONTACT_LINES,
  type CheckedLines,
  type ContactLine,
} from './contact-values.ts';
export {
  addContact,
  BY_FORM,
  BY_HAND,
  CARD_SOURCES,
  CONTACT_LINK,
  endContact,
  setMainContact,
  type ContactCall,
} from './contacts.ts';
export { relinkContact } from './contact-relink.ts';
export { updateContact, type LineChange } from './contact-update.ts';
export { listContacts, type ContactLineView, type ContactView } from './contact-reads.ts';
export { isContactOf } from './contact-locks.ts';
