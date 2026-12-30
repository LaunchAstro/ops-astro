// SPDX-License-Identifier: AGPL-3.0-only
//
// Forms made in the app and shown on a website (#4204): the commands' rows, names, operands and
// data effects, each spread into its own list.
//
// A change is `settings:manage` on the whole business and never an agent's, since a form decides
// what strangers may send in and what they are told. The reads are `settings:read`.

import type { CommandDeclaration } from './surface-declaration.ts';
import { declare, read } from './surface-builders.ts';
import { READ } from './data-effects-shapes.ts';
import { business, writing, type DataEffects } from './data-effects-types.ts';
import type { FormCommandName } from './surface-forms-names.ts';

const manage = (name: FormCommandName, untargetedIdentifiers: readonly string[]) =>
  declare(name, 'manage', {
    collection: 'settings',
    targetsExistingRecord: false,
    untargetedIdentifiers,
  });

export const FORM_SURFACE: readonly CommandDeclaration[] = [
  manage('form.create', []),
  manage('form.save_draft', ['formId']),
  manage('form.publish', ['formId']),
  manage('form.close', ['formId']),
  manage('form.reopen', ['formId']),
  read('form.list', 'settings'),
  read('form.get', 'settings'),
];

/** A form is the business's own: it holds no client's id and nothing a visitor sent. */
export const FORM_EFFECTS: { readonly [Name in FormCommandName]: DataEffects } = {
  'form.create': writing(business('enquiry_forms')),
  'form.save_draft': writing(business('enquiry_forms')),
  'form.publish': writing(business('enquiry_forms', 'enquiry_form_versions')),
  'form.close': writing(business('enquiry_forms')),
  'form.reopen': writing(business('enquiry_forms')),
  'form.list': READ,
  'form.get': READ,
};
