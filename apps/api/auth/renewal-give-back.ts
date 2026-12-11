// SPDX-License-Identifier: AGPL-3.0-only
//
// A renewable cookie given back at sign-out (`renewal.ts` renews it). The
// browser sends the cookie only under `/api/b/`, never to `/api/session/end`,
// so the page gives it back here, beside the renewal. Its session ends in
// every business however old its token, so a sign-out the door refused for an
// expired token still ends it, and no copy of the cookie renews after.

import type { Context, Hono } from 'hono';
import { deleteCookie } from 'hono/cookie';
import {
  digestOf,
  endRenewal,
  holdRenewal,
  type BusinessId,
} from '../../../packages/core-records/src/index.ts';
import { PREFIX } from '../../../packages/core-wire/src/index.ts';
import { CROSS_SITE, NO_CREDENTIAL, refuse, unavailable } from '../answers.ts';
import type { RenewalRoute } from './renewal-custody.ts';
import {
  fromOwnPages,
  namedCookieOf,
  renewableCookieNameFor,
  renewableIdOf,
  SESSION_COOKIE_OPTIONS,
} from './session.ts';

/** Where the page gives a renewable cookie back, beside the renewal, where the cookie is sent. */
export const GIVE_BACK_PATH: string = '/account/sessions/renew/end';

/**
 * `POST /api/b/<key>/account/sessions/renew/end`: the page gives the renewable
 * cookie back at sign-out. Its session ends in every business, however old its
 * token, so a sign-out the door refused for an expired token still ends it and
 * no copy of the cookie renews after. The cookie goes with the answer. Only a
 * token that verifies ends anything, and only its own subject's session.
 */
export function mountGiveBack(api: Hono, options: RenewalRoute): void {
  api.post(`${PREFIX.person}:businessKey${GIVE_BACK_PATH}`, async (context) => {
    context.header('cache-control', 'private, no-store');
    if (!fromOwnPages(context.req)) return refuse(context, CROSS_SITE());
    const cookie = namedCookieOf(context.req);
    if (cookie === undefined) (context as Context).set(NO_CREDENTIAL, true);
    if (cookie?.renewable === true) {
      if ((await endGivenBack(options, cookie.token)) === 'unavailable') {
        return unavailable(context);
      }
      const id = renewableIdOf(cookie.token) ?? '';
      deleteCookie(context, renewableCookieNameFor(id), SESSION_COOKIE_OPTIONS);
    }
    return context.json({ ok: true }, 200);
  });
}

/** The nil id: it names no business; the renewal rows and session endings hold none. */
const NO_BUSINESS = '00000000-0000-0000-0000-000000000000' as BusinessId;

/**
 * A renewable cookie given back (`mountGiveBack`): its session
 * ends for good, in every business, however old its token. A token that does
 * not verify, or names no kept session of its subject, ends nothing; the
 * answer is `'unavailable'` only when the provider's keys cannot be read to tell.
 */
export async function endGivenBack(
  options: RenewalRoute,
  token: string,
): Promise<'given' | 'unavailable'> {
  if (options.renewal === undefined) return 'given';
  const presented = await options.renewal.verify(token);
  if (presented === 'unavailable') return 'unavailable';
  if (presented?.sessionId === undefined) return 'given';
  const { sessionId, subject } = presented;
  await options.database.withBusiness(NO_BUSINESS, async (tx) => {
    const held = await holdRenewal(tx, sessionId);
    if (held?.subjectDigest === digestOf(subject)) await endRenewal(tx, sessionId);
  });
  return 'given';
}
