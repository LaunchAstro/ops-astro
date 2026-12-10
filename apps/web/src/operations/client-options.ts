// SPDX-License-Identifier: AGPL-3.0-only
//
// What the operations client is built with: where the API is, which business and sign-in it
// speaks for, and the seams a test drives it through.

import type { WireRefusal } from './results.ts';

export interface ClientOptions {
  /**
   * Where the API is served from: empty for the page's own origin, an absolute origin in a test.
   * The mount itself is `PREFIX.person`, the one the API serves and the command line sends to.
   */
  readonly origin: string;
  /** `alpha` or `bravo`. It is a path segment, not a claim in a body. */
  readonly businessKey: string;
  /** Signed in: the credential is the session cookie, which no script reads. */
  readonly signedIn: boolean;
  /**
   * Already answered as standing here: a client's login, whose one business the server named at
   * sign-in. Its first `AUTH_NO_MEMBERSHIP` is standing lost, and ends the session.
   */
  readonly admitted?: boolean;
  /** The id of this tab's sign-in: the API reads that session's cookie only. */
  readonly sessionId?: string;
  /** Injected so a test can drive the client without a network or a global. */
  readonly fetch: typeof globalThis.fetch;
  /** Injected for the same reason: a test needs a predictable operation id. */
  readonly newOperationId?: () => string;
  /**
   * The session this client was given is one the API will not vouch for.
   *
   * Called only when signed in: a 401 with no session is a call nobody was
   * signed in for, and ending a session never held reports nothing that happened.
   */
  readonly onSessionEnded?: (refusal: WireRefusal) => void;
}
