// SPDX-License-Identifier: AGPL-3.0-only
//
// `form.list` and `form.get` (#4204): the business's forms, and one with its draft and versions.
// Each is `settings:read` on the business, as the settings are read, so a team member who may not
// change a form can still see it; a client's login holds no such key. Never an agent's. Another
// business's form is the same `NOT_FOUND` as a made-up id.

import { isUuid, listForms, readForm } from '../../../core-records/src/index.ts';
import { missingToPublish } from '../commands/enquiry-form-shape.ts';
import { invalid } from '../commands/operands.ts';
import { refuseNotFound } from '../commands/refusal.ts';
import type { ReadRow } from './read-row.ts';

export const FORM_READS: { readonly [K in 'form.list' | 'form.get']: ReadRow<K> } = {
  'form.list': {
    identifiers: [],
    parse: () => ({ ok: true, operands: {} }),
    spine: false,
    authority: 'declared',
    outsiderNotFound: false,
    serve: async (tx) => ({ ok: true, forms: await listForms(tx) }),
  },
  'form.get': {
    identifiers: ['formId'],
    parse: ({ formId }) =>
      isUuid(formId)
        ? { ok: true, operands: { formId: formId.toLowerCase() } }
        : { ok: false, refusal: invalid('formId', 'Send formId as a form’s id from form.list.') },
    spine: false,
    authority: 'declared',
    outsiderNotFound: false,
    serve: async (tx, _session, { formId }) => {
      const form = await readForm(tx, formId);
      return form === undefined
        ? refuseNotFound(['formId'])
        : { ok: true, form: { ...form, missing: missingToPublish(form.draft) } };
    },
  },
};
