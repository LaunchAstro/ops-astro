// SPDX-License-Identifier: AGPL-3.0-only
//
// The password grant, then the token's cookie, as the sign-in page does them
// (#1999 PR 3): for the sign-out race proofs that once called the retired
// `openSignIn` with a typed business key. The trade keeps `openSession`'s
// rewrite ordering, which is what those proofs hold.

import { adoptToken, signIn, type ApiRoute } from '../../apps/web/src/session/sign-in.ts';

export async function grantAndAdopt(
  route: ApiRoute,
  credentials: { readonly gotrueUrl: string; readonly email: string; readonly password: string },
): Promise<{ readonly ok: true; readonly sessionId: string } | { readonly ok: false }> {
  const granted = await signIn({ ...credentials, fetch: route.fetch });
  if (!granted.ok) return { ok: false };
  const trade = await adoptToken(route, granted.token);
  return trade.answer === 'issued' ? { ok: true, sessionId: trade.sessionId } : { ok: false };
}
