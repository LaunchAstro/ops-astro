// SPDX-License-Identifier: AGPL-3.0-only
//
// Each function this repository builds for Supabase, its built file started
// in Supabase's own runtime at a pinned version (#4014). Node and Deno both
// run a file the runtime does not: a wrong secret is answered 401 before any
// of it is reached, so each case here is an answer past the secret. The
// auth-admin function carries every one of its jobs, a password included,
// between a throwaway Postgres and a stand-in for the login service.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminJob,
  buildFunction,
  builders,
  hostedFunctions,
  MAIL_FROM,
  mailNotice,
  mailTick,
  type BuiltFunction,
  type Settings,
} from '../support/edge-runtime/functions.ts';
import { BUSINESS_KEY, MadeUpBusiness } from '../support/edge-runtime/jobs.ts';
import { RECORD_FILE } from '../support/edge-runtime/lacking.ts';
import { fromInside, openStand, type Asked, type Stand } from '../support/edge-runtime/stand.ts';
import { createFreshDatabase, type FreshDatabase } from '../support/fresh-database.ts';

const SURFACE = new URL('../support/edge-runtime/surface.js', import.meta.url).pathname;
const built = new Map<string, BuiltFunction>();
let stand: Stand;
let db: FreshDatabase;
let business: MadeUpBusiness;

/** The settings that point a function at this suite's own database and login service. */
async function pointed(): Promise<Readonly<Record<string, Settings>>> {
  await db.admin.execute(`grant ops_astro_mail, ops_astro_lookup to "${db.restrictedRole}"`);
  const mail = fromInside(db.restrictedUrl);
  return {
    'auth-admin': {
      SUPABASE_SERVICE_ROLE_KEY: stand.loginServiceKey,
      AUTH_ADMIN_DATABASE_URL: fromInside(db.appUrl),
    },
    'ops-mail': {
      DATABASE_MAIL_URL: mail,
      MAIL_DATABASE_LOOKUP_URL: mail,
      MAIL_BUSINESS_KEYS: BUSINESS_KEY,
    },
  };
}

beforeAll(async () => {
  for (const name of builders.keys()) built.set(name, buildFunction(name));
  stand = await openStand();
  db = await createFreshDatabase({ serverUrl: stand.serverUrl, part: 'edge' });
  business = new MadeUpBusiness(db.admin);
  await business.open();
  const own = await pointed();
  const functions = [...built].map(([name, { file }]) => {
    const settings = { ...hostedFunctions[name]?.settings, ...own[name] };
    return [name, { file, settings }] as const;
  });
  await stand.serve(new Map([...functions, ['surface', { file: SURFACE, settings: {} }]]));
}, 600_000);

afterAll(async () => {
  await db?.drop();
  stand?.close();
  for (const { remove } of built.values()) remove();
}, 120_000);

it('the record the case without Docker reads is what this runtime offers', async () => {
  const offered: unknown = await (await stand.ask({ path: '/surface' })).json();
  await expect(`${JSON.stringify(offered, null, 2)}\n`).toMatchFileSnapshot(RECORD_FILE);
}, 60_000);

describe.each([...builders.keys()])('%s', (name) => {
  const cases = hostedFunctions[name]?.cases ?? [];
  it.each(cases.map((one) => [one.what, one] as const))(
    '%s',
    async (_, { request, status }) => {
      const response = await stand.ask(request);
      // Any other answer is shown whole: a function that did not start says why there.
      const body = response.status === status ? '' : await response.text();
      expect({ status: response.status, body }).toEqual({ status, body: '' });
    },
    60_000,
  );
});

/** One job sent, with its answer and what the login service was asked for it. */
async function send(
  request: Readonly<Record<string, string>>,
): Promise<{ status: number; body: unknown; at: string | null; asked: readonly Asked[] }> {
  const before = (await stand.asked()).length;
  const response = await stand.ask(adminJob(request));
  const text = await response.text();
  return {
    status: response.status,
    body: text.startsWith('{') ? (JSON.parse(text) as unknown) : text,
    at: response.headers.get('x-provider-time'),
    asked: (await stand.asked()).slice(before),
  };
}

const row = async (text: string, ...values: readonly unknown[]): Promise<unknown> =>
  (await db.admin.execute(text, values))[0];

describe('auth-admin, a password', () => {
  it('sets one password: the row claimed, the login service asked, the answer given', async () => {
    const { request, subject } = await business.password();
    const answer = await send(request);
    expect(answer).toMatchObject({ status: 200, body: { ok: true, value: 'done' } });
    expect(answer.at).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/u);
    expect(answer.asked).toEqual([
      {
        method: 'PUT',
        path: `/auth/v1/admin/users/${subject}`,
        body: { password: request['password'] },
        known: true,
      },
    ]);
    const claimed =
      'select dispatch_claimed_at is not null as claimed from public.password_reset_tokens where id = $1';
    expect(await row(claimed, request['id'])).toEqual({ claimed: true });

    // The one receipt is used up, so the same job again changes nothing.
    const again = await send(request);
    expect(again).toMatchObject({ status: 403, body: { ok: false, code: 'REFUSED' }, asked: [] });
  }, 60_000);
});

describe('auth-admin, a login made', () => {
  it('makes the login an accepted invitation is owed', async () => {
    const address = 'made-up@example.test';
    const { request, subject, login } = await business.provision(address);
    const answer = await send(request);
    expect(answer).toMatchObject({ status: 200, body: { ok: true, value: 'made' } });
    expect(answer.asked).toEqual([
      {
        method: 'POST',
        path: '/auth/v1/admin/users',
        body: { id: subject, email: address, email_confirm: true },
        known: true,
      },
    ]);
    const state = 'select state from public.login_provisions where id = $1';
    expect(await row(state, request['id'])).toEqual({ state: 'done' });
    const links =
      'select count(*)::int as links from public.first_password_links where login_id = $1';
    expect(await row(links, login)).toEqual({ links: 1 });
  }, 60_000);
});

describe('auth-admin, an access ended', () => {
  it('bans the login of an ended access', async () => {
    const { request, subject } = await business.ban();
    const answer = await send(request);
    expect(answer).toMatchObject({ status: 200, body: { ok: true, value: 'done' } });
    expect(answer.asked.length).toBeGreaterThan(0);
    for (const { method, path, body, known } of answer.asked)
      expect({ method, path, body, known }).toEqual({
        method: 'PUT',
        path: `/auth/v1/admin/users/${subject}`,
        body: { ban_duration: '876000h' },
        known: true,
      });
    const settled =
      'select sessions_ended_at is not null and login_deactivated_at is not null as settled from public.access_endings where id = $1';
    expect(await row(settled, request['id'])).toEqual({ settled: true });
  }, 60_000);

  it('clears one second factor', async () => {
    const factorId = randomUUID();
    const { request, subject } = await business.factor(factorId);
    const answer = await send(request);
    expect(answer).toMatchObject({ status: 200, body: { ok: true, value: 'done' } });
    expect(answer.asked).toMatchObject([
      {
        method: 'DELETE',
        path: `/auth/v1/admin/users/${subject}/factors/${factorId}`,
        known: true,
      },
    ]);
    const done = 'select done_at is not null as done from public.factor_resets where id = $1';
    expect(await row(done, request['id'])).toEqual({ done: true });
  }, 60_000);
});

describe('ops-mail, against its database', () => {
  it('runs a minute with delivery off, and sends nothing', async () => {
    expect((await stand.ask(mailTick())).status).toBe(204);
    const mail =
      'select mode, (select count(*)::int from ops.mail_jobs) as jobs from ops.mail_control';
    expect(await row(mail)).toEqual({ mode: 'off', jobs: 0 });
  }, 60_000);

  it('keeps the signed notice of its own mail', async () => {
    const notice = mailNotice(MAIL_FROM);
    expect((await stand.ask(notice)).status).toBe(204);
    const kept = 'select kind from ops.mail_events where message_id = $1';
    const { data } = JSON.parse(notice.body) as { data: { email_id: string } };
    expect(await row(kept, data.email_id)).toEqual({ kind: 'email.delivered' });
  }, 60_000);
});
