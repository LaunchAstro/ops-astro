// SPDX-License-Identifier: AGPL-3.0-only
//
// The reads the server refused one owner (#2617): once a read is refused, the
// screens stop asking it again for that owner, whichever face is open.
//
// The owner is the `OperationsClient`. `App.tsx` builds one per session
// object, and every sign-in, business switch and step-up mints a new one, so
// one client is one business, one person and one session. A new owner starts
// with nothing refused and asks again; the old record goes with its client.
//
// Only the server's refusal is kept. A failed, unavailable or malformed
// answer is not a refusal and is asked again. The server stays the authority:
// this only decides what the screens ask for.

import type { OperationsClient, ReadName } from '../operations/client.ts';

const refusedBy = new WeakMap<OperationsClient, Set<ReadName>>();

/** Whether the server refused `client`'s owner the read `name`. */
export const wasRefused = (client: OperationsClient, name: ReadName): boolean =>
  refusedBy.get(client)?.has(name) ?? false;

/** Keep the server's refusal of `name` for `client`'s owner: it is not asked again. */
export function noteRefused(client: OperationsClient, name: ReadName): void {
  const refused = refusedBy.get(client) ?? new Set<ReadName>();
  refusedBy.set(client, refused.add(name));
}
