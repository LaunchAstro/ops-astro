// SPDX-License-Identifier: AGPL-3.0-only
//
// The page's word that the provider refused a password (#1452). The password
// went to the provider alone, so without this report the failed sign-in alert
// never hears of it. A POST from this application's own pages holding the
// email alone, read with no bearer and no cookie.
//
// No login is looked up, and a report past the minute's room is dropped behind
// the same answer, so an answer says nothing about the address or the count.

import type { Context, Hono } from 'hono';
import { refuseCommand } from '../../packages/core-commands/src/index.ts';
import { SIGN_IN_REFUSED_PATH } from '../../packages/core-wire/src/index.ts';
import type { SecuritySignal } from './alerts/detect.ts';
import { CROSS_SITE, readLimited, refuse } from './answers.ts';
import { fromOwnPages } from './auth/session.ts';
import { emailOf } from './password-request.ts';

/** The largest report read: one email address and its JSON. */
const REPORT_BYTES = 512;
/** Reports one API instance passes to the detector in any minute. */
const REPORTS_A_MINUTE = 60;
const MINUTE = 60_000;
const REPORT = 'Send a JSON object holding only `email`, in at most 512 bytes.';

/** Whether one more report fits in the last minute; one that does takes its place. */
function reportRoom(): () => boolean {
  let taken: readonly number[] = [];
  return () => {
    const now = Date.now();
    taken = taken.filter((at) => now - at < MINUTE);
    if (taken.length >= REPORTS_A_MINUTE) return false;
    taken = [...taken, now];
    return true;
  };
}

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
    if (room()) {
      options.observe?.({ kind: 'sign-in-failed', business: '', person: email.toLowerCase() });
    }
    return context.body(null, 204);
  });
}
