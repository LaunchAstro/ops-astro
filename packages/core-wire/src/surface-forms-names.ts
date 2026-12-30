// SPDX-License-Identifier: AGPL-3.0-only
//
// The form commands' names (#4204), part of `CommandName`, and their operands, spread into
// `WRITE_OPERANDS`. In a file that imports nothing, as `surface-docs-names.ts` is.

export type FormCommandName =
  | 'form.create'
  | 'form.save_draft'
  | 'form.publish'
  | 'form.close'
  | 'form.reopen'
  | 'form.list'
  | 'form.get';

/** Each value is checked in its handler (`core-commands/src/commands/enquiry-forms.ts`). */
export const FORM_OPERANDS = {
  'form.create': { name: 'any' },
  'form.save_draft': { formId: 'id', expectedRevision: 'any', name: 'any', draft: 'any' },
  'form.publish': { formId: 'id', expectedRevision: 'any' },
  'form.close': { formId: 'id' },
  'form.reopen': { formId: 'id' },
} as const;
