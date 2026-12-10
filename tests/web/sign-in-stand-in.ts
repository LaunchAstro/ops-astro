// SPDX-License-Identifier: AGPL-3.0-only
//
// The sign-in steps for App tests that stand in for the API (#1999 PR 3).
//
// The page asks the server which business a login belongs to
// (`/api/session/business`), so an App test that signs in needs that answer.
// This wraps the test's own stand-in: the business the case names for the
// email last given to the password grant, a 401 for any other email, `ok` for
// an abandon, no portal for the sign-in's face read (`session.portal`: every
// login here is a teammate's), and a thrown error for any sign-in request the
// case did not expect (the factor step). Everything else goes to the test's
// own stand-in.
//
// These tests prove App's state, stale-data removal and routing. They do not
// prove the lookup, the verifier, the grant or the provider's endings: the
// real-API proofs (`sign-in-page-world.tsx`) do.

import { createHash } from 'node:crypto';

/** The 32 lowercase hex characters the API names a session cookie by, made from a readable name. */
export const sessionIdFor = (name: string): string =>
  createHash('sha256').update(name).digest('hex').slice(0, 32);

const UNKNOWN = { refused: true, code: 'AUTH_UNKNOWN_LOGIN', names: [], fixes: [] };

export interface SignInStandIn {
  readonly fetch: typeof globalThis.fetch;
  /** The business each email belongs to, as this case's server would answer. */
  readonly businessOf: Map<string, string>;
}

/** `inner`, with the business step answered from `businessOf` (email to key). */
export function signInStandIn(
  inner: typeof globalThis.fetch,
  businessOf: Readonly<Record<string, string>> = {},
): SignInStandIn {
  const table = new Map(Object.entries(businessOf));
  let email: string | undefined;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/token?grant_type=password')) {
      email = (JSON.parse(String(init?.body ?? '{}')) as { email?: string }).email;
      return await inner(input, init);
    }
    if (url.endsWith('/api/session/business')) {
      const key = email === undefined ? undefined : table.get(email);
      return key === undefined
        ? Response.json(UNKNOWN, { status: 401 })
        : Response.json({ answer: 'business', key });
    }
    if (url.endsWith('/api/session/abandon')) return Response.json({ ok: true });
    // Every login of these cases is a teammate's: the sign-in's face read answers no portal.
    if (url.endsWith('/session/portal')) return Response.json({ ok: true, portal: null });
    if (url.endsWith('/api/session/factor')) {
      throw new Error(`a sign-in request this case does not expect: ${url}`);
    }
    return await inner(input, init);
  };
  return { fetch, businessOf: table };
}
