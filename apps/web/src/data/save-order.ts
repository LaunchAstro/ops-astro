// SPDX-License-Identifier: AGPL-3.0-only
//
// The number this page gives each of a person's saves, in the order they were
// chosen (`packages/core-wire/src/save-order.ts`, #716). One count for the whole
// page, so two sign-ins of one person are ordered too. A retry of the same save
// carries the number it first left with.

import { saveOrderText } from '../../../../packages/core-wire/src/index.ts';

let page: string | undefined;
let count = 0;

/** The next save's order. A reload is a new page and starts again. */
export function nextSaveOrder(): string {
  page ??= crypto.randomUUID();
  count += 1;
  return saveOrderText({ page, count });
}
