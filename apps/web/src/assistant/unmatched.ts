// SPDX-License-Identifier: AGPL-3.0-only
//
// The Agent drawer on an address no route matches (#3100). It stays mounted under its grant key
// (business, person, session), so a question whose answer was lost keeps its identity, but it
// asks nothing from the address: no page can be added and no new question is sent. A held
// question's resend presents its first request, scope and page included, exactly as first sent
// (`resend.ts`), and nothing of the address. Nothing here is stored.

import type { Replays } from './first-question.ts';
import type { Store } from './store.ts';

export const NOT_HERE =
  'This address is not a page of the app, so nothing is asked from it. Open a page to ask; a ' +
  'question still waiting for its answer can be sent again here, as it was first sent.';

/** Whether `body` is a question tab `key` holds as lost: its resend presents its first request. */
export const holdsOf =
  (replays: Replays) =>
  (key: string, body: string): boolean =>
    replays.resent.holds(key, 'conversation.start', body) ||
    replays.resent.holds(key, 'conversation.message', body);

/** On an unmatched address only a held question goes, with its first request; a new one is refused. */
export const heldTo =
  (
    unmatched: boolean,
    store: Store,
    sender: { readonly holds: (key: string, body: string) => boolean },
    send: (key: string, body: string) => Promise<void>,
  ) =>
  async (key: string, body: string): Promise<void> => {
    if (!unmatched || sender.holds(key, body.trim())) return await send(key, body);
    store.line(key, 'note', NOT_HERE);
    return await Promise.resolve();
  };

/** On an unmatched address a page is not added: the tab says why. */
export const pageTo =
  (unmatched: boolean, store: Store, addPage: (key: string) => void) =>
  (key: string): void => {
    if (unmatched) return void store.line(key, 'note', NOT_HERE);
    addPage(key);
  };
