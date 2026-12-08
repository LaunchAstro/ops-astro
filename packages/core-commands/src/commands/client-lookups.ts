// SPDX-License-Identifier: AGPL-3.0-only
//
// Where the door asks a client's own writes, spread into `prepare.ts`'s
// TARGET_LOOKUPS (moved out for that file's line cap): at that client, party
// scope, so a grant held at one client reaches that client alone. The id is
// taken as sent and read by the handler in this business only, so a foreign
// and a fabricated id are asked alike and both answer NOT_FOUND or
// SCOPE_NOT_GRANTED as the caller's grants decide, never naming the other.

import type { Scope, TenantQuery } from '../../../core-records/src/index.ts';

type Lookup = readonly [string, (tx: TenantQuery, id: string) => Promise<Scope | undefined>];

const atClient = (field: string): Lookup => [
  field,
  (_tx, id) => Promise.resolve({ kind: 'party', id: id.toLowerCase() }),
];

export const CLIENT_TARGET_LOOKUPS: Readonly<
  Record<'client.set_privacy' | 'client.bind_site' | 'record.update', Lookup>
> = {
  // C60: a client's privacy settings.
  'client.set_privacy': atClient('clientId'),
  // #2316: a client's site, bound under the key asked of that client.
  'client.bind_site': atClient('clientId'),
  // #2642: a client's facts; the client record shares the client's id.
  'record.update': atClient('recordId'),
};
