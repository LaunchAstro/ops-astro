// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's login (C39-C), joined into `ClientCommandName` and
// spread into `RECORD_SURFACE`: a teammate gives one contact of a client a
// login to that client's questionnaire, sends its link again, or ends it.
// Each is a person's act under `access:share` asked at that client's party
// scope, so a teammate holding the key at one client reaches that client
// alone, and the owner and administrators, holding it on the whole business,
// reach every client. Never an agent's. One live login or invitation per
// client, so every act names the client alone.
//
// - `client_login.invite` names the client and one of its contacts
//   (`contactRecordId`, as the contact acts name one); the invitation goes to
//   the address on the contact's card. Classed
//   `invitation` for the first-client gate.
// - `client_login.resend` moves the pending invitation's expiry on and owes a
//   new link; the older link dies. Classed `invitation`.
// - `client_login.revoke` ends the pending invitation, or the login an
//   accepted one made: its grants, acting identity and sessions. It changes
//   who may do what, so it takes the access lock exclusively; it only
//   withdraws access, so the gate never holds it.
// - `client_login.get` reads the client's login state, never an address or
//   a link.

import type { CommandDeclaration } from './surface-declaration.ts';
import { declare, read } from './surface-builders.ts';

const AT_CLIENT = {
  collection: 'access',
  targetsExistingRecord: false,
  authorisedOn: 'target',
  untargetedIdentifiers: ['clientId'],
} as const;

export const CLIENT_LOGIN_SURFACE: readonly CommandDeclaration[] = [
  declare('client_login.invite', 'share', {
    ...AT_CLIENT,
    untargetedIdentifiers: ['clientId', 'contactRecordId'],
  }),
  declare('client_login.resend', 'share', AT_CLIENT),
  declare('client_login.revoke', 'share', AT_CLIENT),
  read('client_login.get', 'access', { action: 'share' }),
];

/** `client_login.get`'s answer. */
export interface ClientLoginGetResult {
  readonly ok: true;
  readonly login: ClientLoginView;
}

/** A client's login as it stands: the state alone, never an address or a link. */
export interface ClientLoginView {
  readonly clientId: string;
  readonly state: 'none' | 'pending' | 'active';
  /** The contact the live login or invitation is for; null when there is none. */
  readonly personId: string | null;
  /**
   * That contact's name. A person with a live login leaves the client's contacts list (it lists
   * people outside the team only), so this is where the client's login is named.
   */
  readonly name: string | null;
  /** When the pending invitation lapses; null otherwise. */
  readonly expiresAt: string | null;
  readonly canRenewPassword?: boolean;
  /**
   * The contacts whose earlier login at this client is still being ended (#4120); left out when
   * there are none. `sameAddress` says the contact's card still has that login's address, so a new
   * login there has to wait.
   */
  readonly ending?: readonly { readonly personId: string; readonly sameAddress: boolean }[];
}
