// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access's shared words for where access reaches (C32): a client is
// named only from the read's own client records; a scope the read does not
// list is said as that.

import type {
  AccessPermission,
  AccessReadResult,
  ClientView,
} from '../../../../../packages/core-wire/src/index.ts';

/** The clients a picker offers: an archived one is named on its rows but never offered (#2209). */
export const offeredClients = (
  result: AccessReadResult,
): readonly { readonly value: string; readonly label: string }[] =>
  result.clientRecords
    .filter((each) => each.archived !== true)
    .map((each) => ({ value: each.clientId, label: each.name }));

/** What a permission reaches, in words; a client only by the read's own record. */
export function scopeWords(
  scope: AccessPermission['scope'],
  clients: readonly ClientView[],
): string {
  if (scope.kind === 'business') return 'whole business';
  if (scope.kind === 'record') return 'one record';
  return clients.find((each) => each.clientId === scope.id)?.name ?? 'a client not listed here';
}
