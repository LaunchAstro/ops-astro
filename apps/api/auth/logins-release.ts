// SPDX-License-Identifier: AGPL-3.0-only
//
// An ended client login's address given up at the sign-in provider once its
// ending has settled (`ended-address-release.ts`), over the adapter's one
// distrusting transport (`logins.ts`). The user is kept: GoTrue's
// `PUT /admin/users/<id>` moves it to `<id>@released.invalid` (a reserved
// name, RFC 6761, never delivered, one per user) and bans it again in the
// same call. A user GoTrue names gone (`user_not_found`) is made again under
// its id at that address, banned, so a make of the id still on its way can
// never take the old address: GoTrue holds one user per id and refuses the
// second. That make asked again meets `email_exists` and reads the id back.
// Done is always the user named back at that address with a ban ending at
// least a year from now, so a release never unbans; anything else is a fault
// and the address stays held. Shown on the pinned GoTrue (v2.192.0): the move
// keeps the ban and frees the address for a new user; the remade user's id
// refuses a later make of it with a 500.

import type { ProviderAnswer, ProviderFault } from '../../../packages/core-commands/src/index.ts';

/** GoTrue takes a Go duration; this is 100 years. */
export const BAN_DURATION = '876000h';
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

/** One call's answer as the transport hands it on: the body, or a fault by its kind. */
export type Sent =
  | { readonly status: number; readonly text: string }
  | { readonly fault: ProviderFault; readonly gone?: 'user' | 'factor'; readonly exists?: true };

/** The transport, bound to the provider and its key. */
export type Ask = (
  method: 'PUT' | 'POST' | 'GET',
  path: string,
  body?: Readonly<Record<string, unknown>>,
) => Promise<Sent>;

/** The address an ended login's user is moved to: reserved, never delivered, its own. */
export const releasedAddress = (subject: string): string => `${subject}@released.invalid`;

/** Move the user off its address, banned; a user named gone is made again there, banned. */
export async function release(ask: Ask, subject: string): Promise<ProviderAnswer<void>> {
  const email = releasedAddress(subject);
  const moved = { email, email_confirm: true, ban_duration: BAN_DURATION };
  const put = await ask('PUT', `/admin/users/${subject}`, moved);
  if (!('fault' in put)) return releasedAnswer(put.text, subject, email);
  if (put.gone !== 'user') return { ok: false, fault: put.fault };
  const made = await ask('POST', '/admin/users', { id: subject, ...moved });
  if (!('fault' in made)) return releasedAnswer(made.text, subject, email);
  if (made.exists !== true) return { ok: false, fault: made.fault };
  // The address is held: by this id after an earlier release, or this is not done.
  const read = await ask('GET', `/admin/users/${subject}`);
  return 'fault' in read
    ? { ok: false, fault: read.fault }
    : releasedAnswer(read.text, subject, email);
}

/** The user named back, banned for at least a year from now. */
export function bannedAnswer(text: string, subject: string): ProviderAnswer<void> {
  const user = userOf(text);
  if (user === undefined) return { ok: false, fault: 'malformed' };
  const { id, banned_until: until } = user;
  const ends = typeof until === 'string' && until.length <= 64 ? Date.parse(until) : Number.NaN;
  return id === subject && Number.isFinite(ends) && ends > Date.now() + YEAR_MS
    ? { ok: true, value: undefined }
    : { ok: false, fault: 'malformed' };
}

/** The user named back at its released address, banned for at least a year from now. */
function releasedAnswer(text: string, subject: string, email: string): ProviderAnswer<void> {
  const banned = bannedAnswer(text, subject);
  if (!banned.ok) return banned;
  return userOf(text)?.['email'] === email ? banned : { ok: false, fault: 'malformed' };
}

/** A user answer's fields, when it is one JSON object; else nothing. */
function userOf(text: string): Readonly<Record<string, unknown>> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
    ? (parsed as Readonly<Record<string, unknown>>)
    : undefined;
}
