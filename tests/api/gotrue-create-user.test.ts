// SPDX-License-Identifier: AGPL-3.0-only
//
// #1734: an accepted invitation's login is made at GoTrue under our own id,
// `POST /admin/users` with the subject the accept wrote, the invitation's
// address and the address confirmed (the accept's link proved it). Done is
// the user named back by that id and address. A repeat after a lost answer
// meets `email_exists`; the user read back by our id with the same address is
// done. The address held by another id is `taken`, never done, so nothing is
// mailed to it. Everything else is a fault by its kind, distrusted as the
// adapter's other calls are. No database: the provider is a fake fetch.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createGoTrueLogins } from '../../apps/api/auth/logins.ts';

const CANARY = 'CANARY-1734-create-user-7d02b9';
const base = 'http://127.0.0.1:9/auth/v1';
const address = 'jo.joiner@example.test';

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

const user =
  (id: string, email: string = address): Answer =>
  () =>
    Response.json({ id, email });
const exists: Answer = () =>
  Response.json({ code: 422, error_code: 'email_exists', msg: CANARY }, { status: 422 });
const gone: Answer = () =>
  Response.json({ code: 404, error_code: 'user_not_found', msg: CANARY }, { status: 404 });

async function madeUnderOurId(): Promise<void> {
  const subject = randomUUID();
  const { logins, sent } = adapter([user(subject, 'Jo.Joiner@Example.test')]);
  expect(await logins.createUser?.(subject, address)).toEqual({ ok: true, value: 'made' });
  expect(sent).toEqual([
    {
      url: `${base}/admin/users`,
      method: 'POST',
      body: { id: subject, email: address, email_confirm: true },
      redirect: 'error',
    },
  ]);
}

async function repeatAfterLostAnswerIsDone(): Promise<void> {
  const subject = randomUUID();
  const { logins, sent } = adapter([exists, user(subject)]);
  expect(await logins.createUser?.(subject, address)).toEqual({ ok: true, value: 'made' });
  expect(sent.map((call) => `${String(call.method)} ${call.url}`)).toEqual([
    `POST ${base}/admin/users`,
    `GET ${base}/admin/users/${subject}`,
  ]);
  expect(sent[1]?.body).toBeUndefined();
}

async function anotherIdHoldsTheAddress(): Promise<void> {
  const subject = randomUUID();
  // No user under our id: the address belongs to another login.
  const first = adapter([exists, gone]);
  expect(await first.logins.createUser?.(subject, address)).toEqual({ ok: true, value: 'taken' });
  // Our id read back with another address: never ours to mail.
  const second = adapter([exists, user(subject, 'someone.else@example.test')]);
  expect(await second.logins.createUser?.(subject, address)).toEqual({ ok: true, value: 'taken' });
}

const HOSTILE: readonly (readonly Answer[])[] = [
  [() => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } })],
  [() => new Response('x'.repeat(64 * 1024), { status: 200 })],
  [() => new Response('not json', { status: 200 })],
  [user(randomUUID())],
  [() => Response.json([{ id: randomUUID(), email: address }])],
  [() => Response.json({ msg: CANARY }, { status: 500 })],
  [() => Response.json({ error_code: 'weak_password', msg: CANARY }, { status: 422 })],
  [() => Response.json({ error_code: 'user_not_found', msg: CANARY }, { status: 404 })],
  [exists, () => Response.json({ msg: CANARY }, { status: 500 })],
  [exists, () => new Response(null, { status: 307, headers: { location: 'http://127.0.0.1:1/' } })],
  [exists, () => Response.json({ error_code: 'something_else', msg: CANARY }, { status: 404 })],
  [exists, exists],
  [
    async () =>
      await new Promise<Response>((resolve) => {
        setTimeout(() => resolve(Response.json({ id: 'late', email: address })), 400);
      }),
  ],
];

async function hostileNeverDone(): Promise<void> {
  for (const [index, answers] of HOSTILE.entries()) {
    const subject = randomUUID();
    const { logins } = adapter(answers, 200);
    // oxlint-disable-next-line no-await-in-loop -- one hostile answer at a time
    const answer = await logins.createUser?.(subject, address);
    expect(answer?.ok, `hostile answer ${String(index)}`).toBe(false);
    expect(JSON.stringify(answer)).not.toContain(CANARY);
  }
}

async function badInputSendsNothing(): Promise<void> {
  const { logins, sent } = adapter([]);
  const refused = { ok: false, fault: 'refused' };
  expect(await logins.createUser?.('../admin', address)).toEqual(refused);
  expect(await logins.createUser?.(randomUUID(), '')).toEqual(refused);
  expect(await logins.createUser?.(randomUUID(), 'no-at-sign')).toEqual(refused);
  expect(await logins.createUser?.(randomUUID(), `${'a'.repeat(320)}@example.test`)).toEqual(
    refused,
  );
  expect(sent).toHaveLength(0);
}

describe("#1734 GoTrue makes an accepted invitation's login under our id", () => {
  it(
    '#1734 create: POST /admin/users with our id and the confirmed address is made',
    madeUnderOurId,
  );
  it(
    '#1734 create: a repeat after a lost answer reads our id back and is made',
    repeatAfterLostAnswerIsDone,
  );
  it('#1734 create: the address under another id is taken, never made', anotherIdHoldsTheAddress);
  it('#1734 create: every hostile answer is a fault naming none of its words', hostileNeverDone);
  it('#1734 create: a malformed id or address sends nothing', badInputSendsNothing);
});
