// SPDX-License-Identifier: AGPL-3.0-only
//
// The rows for the forms made in the app (#4204) of `operation-inventory.ts` and
// `cd-alternatives.ts`, recorded by hand as theirs are, and apart from them for their line cap.

export const FORM_OPERATIONS = {
  'form.close': 'identifier',
  'form.create': 'target-free',
  'form.get': 'identifier',
  'form.list': 'target-free',
  'form.publish': 'identifier',
  'form.reopen': 'identifier',
  'form.save_draft': 'identifier',
} as const;

/** A form is named by its id, and compared in the same executed case as a Docs page. */
export const FORM_ALTERNATIVES = {
  'form.save_draft': ['formId', 'docs'],
  'form.publish': ['formId', 'docs'],
  'form.close': ['formId', 'docs'],
  'form.reopen': ['formId', 'docs'],
  'form.get': ['formId', 'docs'],
} as const;
