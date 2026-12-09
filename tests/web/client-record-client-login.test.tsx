// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* eslint-disable max-lines-per-function -- one suite on one stand-in, its cases in order */
//
// A client's record on the Clients panel shows who has the client's one login, from
// `client_login.get`: with none, Give login to one contact with an email address; an invitation
// waiting names its contact and when the link lapses, with Send again and End login; a login in
// use names its contact, with End login. End login sends nothing until it is confirmed. An
// archived client is given no new login and no new link, and its login can still be ended. A
// reader refused the read sees no card at all. A refusal shows in the server's words, and a
// write whose answer was lost keeps its operation id when it is sent again. A server stand-in
// answers; every name and address is made up.

import { afterEach, describe, expect, it } from 'vitest';
import { ClientsScreen } from '../../apps/web/src/screens/Clients.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';

const CLIENT = { clientId: '7a3c1f0e-0000-4000-8000-0000000002c1', name: 'Harbour Physio' };
const RUTH = '7a3c1f0e-0000-4000-8000-0000000002a1';
const LEE = '7a3c1f0e-0000-4000-8000-0000000002a2';
const RUTH_EMAIL = 'ruth@example.test';
const LAPSES = '2026-12-16T03:30:00.000Z';
const DAY = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium' });

const contact = (personId: string, name: string, email: string | null) => ({
  personId,
  name,
  role: null,
  isMain: false,
  email,
  phone: null,
  lines: [],
  revision: 1,
  startedAt: '2026-12-01T00:00:00.000Z',
});

function recordGet(options: { readonly archived: boolean; readonly emails: boolean }) {
  return {
    ok: true,
    record: {
      recordId: CLIENT.clientId,
      name: CLIENT.name,
      revision: 3,
      archived: options.archived,
      externalIds: [],
      fields: [{ key: 'abn', label: 'ABN', format: 'abn', value: null }],
    },
    contacts: options.emails
      ? [contact(RUTH, 'Ruth Park', RUTH_EMAIL), contact(LEE, 'Lee Wong', null)]
      : [contact(LEE, 'Lee Wong', null)],
    services: [],
    brandVoiceRecordId: null,
  };
}

type State = 'none' | 'pending' | 'active';

const loginOf = (state: State) => ({
  ok: true,
  login: {
    clientId: CLIENT.clientId,
    state,
    personId: state === 'none' ? null : RUTH,
    name: state === 'none' ? null : 'Ruth Park',
    expiresAt: state === 'pending' ? LAPSES : null,
  },
});

const applied = () => json({ ok: true, outcome: 'applied', detail: {} });
const refused = (code: string, names: readonly string[], fixes: readonly string[], status = 409) =>
  json({ refused: true, code, names, fixes }, status);

interface Sent {
  readonly path: string;
  readonly body: Record<string, unknown>;
}

interface Stand {
  readonly client: OperationsClient;
  readonly sent: Sent[];
}

/**
 * A server: one client in the book and its record. `client_login.get` answers the next of
 * `logins` (the last one again once they run out); each write answers the next of `writes`,
 * where `'lost'` is a write whose answer never arrives.
 */
function standIn(options: {
  readonly logins: readonly (() => Response)[];
  readonly writes?: readonly ((() => Response) | 'lost')[];
  readonly archived?: boolean;
  readonly emails?: boolean;
}): Stand {
  const sent: Sent[] = [];
  const logins = [...options.logins];
  const writes = [...(options.writes ?? [])];
  const record = recordGet({
    archived: options.archived ?? false,
    emails: options.emails ?? true,
  });
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (url, init) => {
      const path = new URL(String(url)).pathname;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      sent.push({ path, body });
      if (/\/client_login\/(invite|resend|revoke)$/u.test(path)) {
        const next = writes.shift() ?? applied;
        return next === 'lost'
          ? Promise.reject(new TypeError('Failed to fetch'))
          : Promise.resolve(next());
      }
      if (path.endsWith('/client_login/get')) {
        const next = logins.length > 1 ? logins.shift() : logins[0];
        return Promise.resolve(next === undefined ? json({}, 500) : next());
      }
      const answer = path.endsWith('/client/list')
        ? json({ ok: true, clients: [CLIENT] })
        : path.endsWith('/record/get')
          ? json(record)
          : path.endsWith('/team/list')
            ? json({ ok: true, people: [] })
            : path.endsWith('/service/list')
              ? json({ ok: true, services: [] })
              : path.endsWith('/questionnaire/get')
                ? refused('SCOPE_NOT_GRANTED', [], [], 403)
                : new Response('{}', { status: 404 });
      return Promise.resolve(answer);
    },
  });
  return { client, sent };
}

const live: Mounted[] = [];
afterEach(async () => {
  for (const page of live.splice(0)) {
    // eslint-disable-next-line no-await-in-loop -- one act() scope at a time
    await page.unmount();
  }
});

async function opened(stand: Stand): Promise<Mounted> {
  const page = await mount(<ClientsScreen client={stand.client} grantKey="alpha:ada" />);
  live.push(page);
  await settle();
  await page.click(`[aria-label="Open ${CLIENT.name}'s record"]`);
  await settle();
  await settle();
  return page;
}

async function press(page: Mounted, selector: string): Promise<void> {
  await page.click(selector);
  await settle();
  await settle();
}

const card = (page: Mounted): Element | null => page.find('[data-client-login]');
const button = (page: Mounted, selector: string): HTMLButtonElement | null =>
  page.find(`[data-client-login] ${selector}`) as HTMLButtonElement | null;

/** The writes sent, without the reads around them. */
const writesOf = (stand: Stand) =>
  stand.sent
    .filter((each) => /\/client_login\/(invite|resend|revoke)$/u.test(each.path))
    .map((each) => ({ act: each.path.split('/').slice(-2).join('.'), body: each.body }));

const loginReads = (stand: Stand): number =>
  stand.sent.filter((each) => each.path.endsWith('/client_login/get')).length;

describe("a client's login on the client record", () => {
  it('with no login, Give login offers only contacts with an email address and invites the one chosen', async () => {
    const stand = standIn({
      logins: [() => json(loginOf('none')), () => json(loginOf('pending'))],
    });
    const page = await opened(stand);
    expect(card(page)?.getAttribute('data-client-login')).toBe('none');
    const offered = page
      .all('#client-login-pick option')
      .map((option) => (option as HTMLOptionElement).value)
      .filter((value) => value !== '');
    expect(offered).toEqual([RUTH]);
    expect(button(page, '[data-login-give]')?.disabled).toBe(true);
    await page.choose('#client-login-pick', RUTH);
    await press(page, '[data-login-give]');
    expect(writesOf(stand)).toEqual([
      {
        act: 'client_login.invite',
        body: {
          clientId: CLIENT.clientId,
          contactRecordId: RUTH,
          operationId: expect.any(String) as string,
        },
      },
    ]);
    // Read again once applied: the card now shows the invitation waiting.
    expect(loginReads(stand)).toBe(2);
    expect(card(page)?.getAttribute('data-client-login')).toBe('pending');
  });

  it('with no contact holding an email address, it says to add one and offers no Give login', async () => {
    const page = await opened(standIn({ logins: [() => json(loginOf('none'))], emails: false }));
    expect(card(page)?.textContent).toContain('Add an email address to a contact');
    expect(button(page, '[data-login-give]')).toBeNull();
  });

  it('an invitation waiting names its contact, never the address, says when the link lapses, and Send again resends it', async () => {
    const stand = standIn({ logins: [() => json(loginOf('pending'))] });
    const page = await opened(stand);
    const text = card(page)?.textContent ?? '';
    expect(text).toContain('Ruth Park');
    expect(text).toContain(DAY.format(new Date(LAPSES)));
    expect(text).not.toContain(RUTH_EMAIL);
    expect(button(page, '[data-login-give]')).toBeNull();
    await press(page, '[data-login-resend]');
    expect(writesOf(stand)).toEqual([
      {
        act: 'client_login.resend',
        body: { clientId: CLIENT.clientId, operationId: expect.any(String) as string },
      },
    ]);
    expect(loginReads(stand)).toBe(2);
  });

  it('a login in use names its contact and offers End login alone', async () => {
    const page = await opened(standIn({ logins: [() => json(loginOf('active'))] }));
    expect(card(page)?.getAttribute('data-client-login')).toBe('active');
    expect(card(page)?.textContent).toContain('Ruth Park');
    expect(card(page)?.textContent).not.toContain(RUTH_EMAIL);
    expect(button(page, '[data-login-end]')).not.toBeNull();
    expect(button(page, '[data-login-resend]')).toBeNull();
    expect(button(page, '[data-login-give]')).toBeNull();
  });

  it.each(['pending', 'active'] as const)(
    'End login (%s) sends nothing until confirmed, Keep it sends nothing, and the confirmation ends it',
    async (state) => {
      const stand = standIn({ logins: [() => json(loginOf(state)), () => json(loginOf('none'))] });
      const page = await opened(stand);
      await press(page, '[data-login-end]');
      expect(writesOf(stand)).toEqual([]);
      if (state === 'active') {
        expect(card(page)?.textContent).toContain('anyone signed in with it is signed out');
      }
      await press(page, '[data-login-keep]');
      expect(button(page, '[data-login-confirm]')).toBeNull();
      expect(writesOf(stand)).toEqual([]);
      await press(page, '[data-login-end]');
      await press(page, '[data-login-confirm]');
      expect(writesOf(stand)).toEqual([
        {
          act: 'client_login.revoke',
          body: { clientId: CLIENT.clientId, operationId: expect.any(String) as string },
        },
      ]);
      expect(card(page)?.getAttribute('data-client-login')).toBe('none');
    },
  );

  it('an archived client is given no login and no new link, and its login can still be ended', async () => {
    const none = await opened(standIn({ logins: [() => json(loginOf('none'))], archived: true }));
    expect(card(none)).not.toBeNull();
    expect(button(none, '[data-login-give]')).toBeNull();
    expect(none.find('#client-login-pick')).toBeNull();
    const stand = standIn({ logins: [() => json(loginOf('pending'))], archived: true });
    const pending = await opened(stand);
    expect(button(pending, '[data-login-resend]')).toBeNull();
    await press(pending, '[data-login-end]');
    await press(pending, '[data-login-confirm]');
    expect(writesOf(stand).map((write) => write.act)).toEqual(['client_login.revoke']);
  });

  it.each([
    ['SCOPE_NOT_GRANTED', 403, []],
    ['NOT_FOUND', 404, ['clientId']],
  ])(
    'a reader refused the read (%s) sees no Client login card, while the rest of the record draws',
    async (code, status, names) => {
      const page = await opened(standIn({ logins: [() => refused(code, names, [], status)] }));
      expect(page.find('[data-client-record] h2')?.textContent).toBe(CLIENT.name);
      expect(card(page)).toBeNull();
      expect(page.text()).not.toContain('Client login');
    },
  );

  it("a refused write shows the server's words", async () => {
    const fix =
      'This address already has an Ops Astro login or invitation. Give the login to a contact with a different address.';
    const stand = standIn({
      logins: [() => json(loginOf('none'))],
      writes: [() => refused('LOGIN_HELD_ELSEWHERE', ['contactRecordId'], [fix])],
    });
    const page = await opened(stand);
    await page.choose('#client-login-pick', RUTH);
    await press(page, '[data-login-give]');
    const alert = page.find('[data-client-login] [role="alert"]');
    expect(alert?.textContent).toBe(`LOGIN_HELD_ELSEWHERE (contactRecordId). ${fix}`);
  });

  it('a write whose answer was lost is sent again with the same operation id; an answered one is not', async () => {
    const stand = standIn({
      logins: [() => json(loginOf('pending'))],
      writes: ['lost', () => refused('CLIENT_ARCHIVED', ['clientId'], []), applied],
    });
    const page = await opened(stand);
    await press(page, '[data-login-resend]');
    expect(page.find('[data-client-login] [role="alert"]')).not.toBeNull();
    await press(page, '[data-login-resend]');
    await press(page, '[data-login-resend]');
    const ids = writesOf(stand).map((write) => write.body['operationId']);
    expect(ids).toHaveLength(3);
    // The lost answer's retry carries its id; after an answer, the next press is a new intent.
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[1]);
  });

  it('asks for the opened client alone, and draws no email address anywhere in the card', async () => {
    const stand = standIn({ logins: [() => json(loginOf('none'))] });
    const page = await opened(stand);
    const asked = stand.sent.filter((each) => each.path.endsWith('/client_login/get'));
    expect(asked.map((each) => each.body)).toEqual([{ clientId: CLIENT.clientId }]);
    expect(card(page)?.textContent).not.toContain(RUTH_EMAIL);
  });
});
