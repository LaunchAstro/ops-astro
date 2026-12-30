// SPDX-License-Identifier: AGPL-3.0-only
//
// A form's state in words, for the list and the form's own page (#4206).

import type { FormState } from '../../../../../packages/core-wire/src/index.ts';

export const STATE_WORDS: Readonly<Record<FormState, string>> = {
  draft: 'Draft',
  published: 'Published',
  closed: 'Closed',
};
