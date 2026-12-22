// SPDX-License-Identifier: AGPL-3.0-only
//
// The made-up client, contacts and stand-in API the client login's web tests share: one
// client in the book and its record, `client_login.get` answered from a queue, and each write
// answered from another, where a lost one never gets an answer. The login is drawn in the card
// of the contact it is for, so `opened` opens a contact's card. No API and no data. Every name
// and address is made up.

import { afterEach } from 'vitest';
import { ClientsScreen } from '../../apps/web/src/screens/Clients.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';

export const CLIENT = { clientId: '7a3c1f0e-0000-4000-8000-0000000002c1', name: 'Harbour Physio' };
export const RUTH = '7a3c1f0e-0000-4000-8000-0000000002a1';
export const LEE = '7a3c1f0e-0000-4000-8000-0000000002a2';
export const RUTH_EMAIL = 'ruth@example.test';
export const LAPSES = '2026-12-16T03:30:00.000Z';
export const DAY = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium' });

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

export const loginOf = (state: State) => ({
  ok: true,
  login: {
    clientId: CLIENT.clientId,
    state,
    personId: state === 'none' ? null : RUTH,
    name: state === 'none' ? null : 'Ruth Park',
    expiresAt: state === 'pending' ? LAPSES : null,
  },
});

export const applied = () => json({ ok: true, outcome: 'applied', detail: {} });
export const refused = (
  code: string,
  names: readonly string[],
  fixes: readonly string[],
  status = 409,
) => json({ refused: true, code, names, fixes }, status);

interface Sent {
  readonly path: string;
  readonly body: Record<string, unknown>;
}

export interface Stand {
  readonly client: OperationsClient;
  readonly sent: Sent[];
}

/**
 * A server: one client in the book and its record. `client_login.get` answers the next of
 * `logins` (the last one again once they run out); each write answers the next of `writes`,
 * where `'lost'` is a write whose answer never arrives. `record.get` answers the next of
 * `records` the same way, where `'down'` is a read the API cannot answer.
 */
export function standIn(options: {
  readonly logins: readonly (() => Response)[];
  readonly writes?: readonly ((() => Response) | 'lost')[];
  readonly archived?: boolean;
  readonly emails?: boolean;
  readonly records?: readonly ('ok' | 'down')[];
}): Stand {
  const sent: Sent[] = [];
  const logins = [...options.logins];
  const writes = [...(options.writes ?? [])];
  const records = [...(options.records ?? ['ok'])];
  const record = recordGet({ archived: options.archived ?? false, emails: options.emails ?? true });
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
          ? (records.length > 1 ? records.shift() : records[0]) === 'down'
            ? json({}, 503)
            : json(record)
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

/** Open the client's record, then the card of `who` (Ruth by default) where it is listed. */
export async function opened(stand: Stand, who = RUTH): Promise<Mounted> {
  const page = await mount(<ClientsScreen client={stand.client} grantKey="alpha:ada" />);
  live.push(page);
  await settle();
  await page.click(`[aria-label="Open ${CLIENT.name}'s record"]`);
  await settle();
  await settle();
  await openContact(page, who);
  return page;
}

/** Open a contact's card from its chip, if the chip is drawn. */
export async function openContact(page: Mounted, who: string): Promise<void> {
  if (page.find(`[data-contact-chip="${who}"]`) === null) return;
  await page.click(`[data-contact-chip="${who}"]`);
  await settle();
}

export async function press(page: Mounted, selector: string): Promise<void> {
  await page.click(selector);
  await settle();
  await settle();
}

export const card = (page: Mounted): Element | null => page.find('[data-client-login]');
/** The login state the card draws, from its own attribute. */
export const stateOf = (page: Mounted): string | undefined =>
  (card(page) as HTMLElement | null)?.dataset['clientLogin'];
export const button = (page: Mounted, selector: string): HTMLButtonElement | null =>
  page.find(`[data-client-login] ${selector}`) as HTMLButtonElement | null;

/** The writes sent, without the reads around them. */
export const writesOf = (stand: Stand) =>
  stand.sent
    .filter((each) => /\/client_login\/(invite|resend|revoke)$/u.test(each.path))
    .map((each) => ({ act: each.path.split('/').slice(-2).join('.'), body: each.body }));

export const loginReads = (stand: Stand): number =>
  stand.sent.filter((each) => each.path.endsWith('/client_login/get')).length;
