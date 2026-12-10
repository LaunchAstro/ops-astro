// SPDX-License-Identifier: AGPL-3.0-only
//
// An ended client login's provider user gives its address up once its ending
// has settled, so the same person can be given a login again at that address.
// The user is re-keyed, never deleted: GoTrue's `PUT /admin/users/<id>` moves
// its email to `<id>@released.invalid` (a reserved name that never delivers,
// one per user) and bans it again in the same call. When GoTrue names the user
// gone, a banned user is made under that id at that address instead, so a
// make of the id still on its way can never take the old address: GoTrue
// refuses a second user under one id. Asked again, that make meets
// `email_exists` and reads the id back. Done is always the user named back by
// that id with that address and a ban ending at least a year from now, so a
// release can never unban. Everything else is a fault by its kind, distrusted
// as the adapter's other calls are. No database: the provider is a fake fetch.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createGoTrueLogins } from '../../apps/api/auth/logins.ts';

const CANARY = 'CANARY-release-address-41c7e2';
const base = 'http://127.0.0.1:9/auth/v1';
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

type Answer = () => Response | Promise<Response>;

/** The adapter over a fake fetch answering each call in turn, and what it was sent. */
function adapter(answers: readonly Answer[], timeoutMs = 2000) {
  const sent: { url: string; method: string | undefined; body: unknown; redirect: unknown }[] = [];
  const logins = createGoTrueLogins({
    baseUrl: base,
    adminKey: () => Promise.resolve('admin-key'),
    timeoutMs,
    maxBytes: 16 * 1024,
    fetch: async (input, init) => {
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      sent.push({ url: String(input), method: init?.method, body, redirect: init?.redirect });
      const answer = answers[sent.length - 1];
      if (answer === undefined) throw new Error('an unexpected call');
      return await answer();
    },
  });
  return { logins, sent };
}

const released = (subject: string): string => `${subject}@released.invalid`;
const banEnds = (ms: number): string => new Date(Date.now() + ms).toISOString();

const user =
  (id: string, email: string, bannedUntil: string | null = banEnds(50 * YEAR_MS)): Answer =>
  () =>
    Response.json({ id, email, banned_until: bannedUntil });
const gone: Answer = () =>
  Response.json({ code: 404, error_code: 'user_not_found', msg: CANARY }, { status: 404 });
const exists: Answer = () =>
  Response.json({ code: 422, error_code: 'email_exists', msg: CANARY }, { status: 422 });
const failed: Answer = () => Response.json({ msg: CANARY }, { status: 500 });
const tombstone = (subject: string) => ({
  id: subject,
  email: released(subject),
  email_confirm: true,
  ban_duration: '876000h',
});

async function reKeyedAndBanned(): Promise<void> {
  const subject = randomUUID();
  const { logins, sent } = adapter([user(subject, released(subject))]);
  expect(await logins.releaseAddress?.(subject)).toEqual({ ok: true, value: undefined });
  expect(sent).toEqual([
    {
      url: `${base}/admin/users/${subject}`,
      method: 'PUT',
      body: { email: released(subject), email_confirm: true, ban_duration: '876000h' },
      redirect: 'error',
    },
  ]);
}

async function goneLeavesABannedTombstone(): Promise<void> {
  const subject = randomUUID();
  const { logins, sent } = adapter([gone, user(subject, released(subject))]);
  expect(await logins.releaseAddress?.(subject)).toEqual({ ok: true, value: undefined });
  expect(sent.map((call) => [call.method, call.url, call.body])).toEqual([
    [
      'PUT',
      `${base}/admin/users/${subject}`,
      { email: released(subject), email_confirm: true, ban_duration: '876000h' },
    ],
    ['POST', `${base}/admin/users`, tombstone(subject)],
  ]);
}

async function tombstoneAskedAgainIsReadBack(): Promise<void> {
  const subject = randomUUID();
  const { logins, sent } = adapter([gone, exists, user(subject, released(subject))]);
  expect(await logins.releaseAddress?.(subject)).toEqual({ ok: true, value: undefined });
  expect(sent.map((call) => `${String(call.method)} ${call.url}`)).toEqual([
    `PUT ${base}/admin/users/${subject}`,
    `POST ${base}/admin/users`,
    `GET ${base}/admin/users/${subject}`,
  ]);
  expect(sent[2]?.body).toBeUndefined();
}

/** After GoTrue named the user gone: each answer to the tombstone's make that is never done. */
const TOMBSTONE_HOSTILE: readonly ((subject: string) => readonly Answer[])[] = [
  // A make of the id got there first: GoTrue refuses a second user under it.
  () => [failed],
  (subject) => [user(subject, released(subject), null)],
  (subject) => [user(randomUUID(), released(subject))],
  (subject) => [exists, user(subject, 'jo.joiner@example.test')],
  (subject) => [exists, user(subject, released(subject), null)],
  () => [exists, gone],
  () => [exists, failed],
  () => [
    () => Response.json({ error_code: 'email_address_invalid', msg: CANARY }, { status: 400 }),
  ],
];

async function tombstoneHostileNeverReleased(): Promise<void> {
  for (const [index, answers] of TOMBSTONE_HOSTILE.entries()) {
    const subject = randomUUID();
    const { logins } = adapter([gone, ...answers(subject)], 200);
    // oxlint-disable-next-line no-await-in-loop -- one hostile answer at a time
    const said = await logins.releaseAddress?.(subject);
    expect(said?.ok, `tombstone answer ${String(index)}`).toBe(false);
    expect(JSON.stringify(said)).not.toContain(CANARY);
  }
}

const HOSTILE: readonly ((subject: string) => Answer)[] = [
  // The address left where it was: the provider still holds it.
  (subject) => user(subject, 'jo.joiner@example.test'),
  // Re-keyed, but no longer banned, or banned for less than a year.
  (subject) => user(subject, released(subject), null),
  (subject) => user(subject, released(subject), banEnds(24 * 60 * 60 * 1000)),
  (subject) => user(subject, released(subject), 'not a time'),
  // Another user named back.
  (subject) => user(randomUUID(), released(subject)),
  // Another user's released address.
  (subject) => user(subject, released(randomUUID())),
  () => () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } }),
  () => () => new Response('x'.repeat(64 * 1024), { status: 200 }),
  () => () => new Response('not json', { status: 200 }),
  (subject) => () => Response.json([{ id: subject }]),
  () => () => Response.json({ msg: CANARY }, { status: 500 }),
  // A host whose address rules refuse the reserved name: the address stays held.
  () => () => Response.json({ error_code: 'email_address_invalid', msg: CANARY }, { status: 400 }),
  () => () => Response.json({ error_code: 'email_exists', msg: CANARY }, { status: 422 }),
  () => () => Response.json({ error_code: 'something_else', msg: CANARY }, { status: 404 }),
  () => async () =>
    await new Promise<Response>((resolve) => {
      setTimeout(() => resolve(Response.json({ id: 'late' })), 400);
    }),
];

async function hostileNeverReleased(): Promise<void> {
  for (const [index, answer] of HOSTILE.entries()) {
    const subject = randomUUID();
    const { logins } = adapter([answer(subject)], 200);
    // oxlint-disable-next-line no-await-in-loop -- one hostile answer at a time
    const said = await logins.releaseAddress?.(subject);
    expect(said?.ok, `hostile answer ${String(index)}`).toBe(false);
    expect(JSON.stringify(said)).not.toContain(CANARY);
  }
}

async function badSubjectSendsNothing(): Promise<void> {
  const { logins, sent } = adapter([]);
  expect(await logins.releaseAddress?.('../admin')).toEqual({ ok: false, fault: 'refused' });
  expect(await logins.releaseAddress?.('')).toEqual({ ok: false, fault: 'refused' });
  expect(sent).toHaveLength(0);
}

describe("GoTrue gives an ended login's address up, keeping the user banned", () => {
  it('release: PUT re-keys the user to its reserved address and bans it again', reKeyedAndBanned);
  it(
    'release: a user GoTrue names gone is made again under its id, banned at the reserved address',
    goneLeavesABannedTombstone,
  );
  it(
    'release: that make asked again reads the banned user back by its id',
    tombstoneAskedAgainIsReadBack,
  );
  it('release: every other answer to that make is a fault', tombstoneHostileNeverReleased);
  it('release: every other answer is a fault naming none of its words', hostileNeverReleased);
  it('release: a malformed id sends nothing', badSubjectSendsNothing);
});
