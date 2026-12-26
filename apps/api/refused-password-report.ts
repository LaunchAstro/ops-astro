// SPDX-License-Identifier: AGPL-3.0-only
//
// The page's word that the provider refused a password (#1452). The password
// went to the provider alone, so without this report the failed sign-in alert
// never hears of it. A POST from this application's own pages holding the
// email alone, read with no bearer and no cookie.
//
// No login is looked up, and a report past its room (`refused-password-room.ts`)
// is dropped behind the same answer, so an answer says nothing about the address
// or the count. The signal is the report's own, apart from the failures the API
// saw itself.

import type { Context, Hono } from 'hono';
import { refuseCommand } from '../../packages/core-commands/src/index.ts';
import { SIGN_IN_REFUSED_PATH } from '../../packages/core-wire/src/index.ts';
import type { SecuritySignal } from './alerts/detect.ts';
import { CROSS_SITE, readLimited, refuse } from './answers.ts';
import { fromOwnPages } from './auth/session.ts';
import { emailOf } from './password-request.ts';
import { reportRoom } from './refused-password-room.ts';

/** The largest report read: one email address and its JSON. */
const REPORT_BYTES = 512;
const REPORT = 'Send a JSON object holding only `email`, in at most 512 bytes.';

export function mountRefusedReport(
  api: Hono,
  options: { readonly observe?: (signal: SecuritySignal) => void },
): void {
  const room = reportRoom();
  api.post(SIGN_IN_REFUSED_PATH, async (context: Context) => {
    context.header('cache-control', 'private, no-store');
    if (!fromOwnPages(context.req)) return refuse(context, CROSS_SITE());
    const text = await readLimited(context.req.raw, REPORT_BYTES);
    const email = text === undefined ? undefined : await emailOf(new Response(text));
    if (email === undefined) {
      return refuse(context, refuseCommand('COMMAND_BODY_INVALID', [], [REPORT]));
    }
    const slot = room.take(email.toLowerCase());
    if (slot !== null) options.observe?.({ kind: 'password-refused', slot });
    return context.body(null, 204);
  });
}
