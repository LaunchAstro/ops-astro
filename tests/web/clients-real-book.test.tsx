// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// The Clients page draws the business's own clients from `client.board`, the
// dock's Clients panel draws them from `client.list` (C32), and Add client
// sends `client.create`. No made-up client book is drawn by the application,
// so none reaches production.

import { act } from 'react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { json, open } from './mp-2-1-support.tsx';
import { ClientsScreen } from '../../apps/web/src/screens/Clients.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import type { ClientBoardRow } from '../../packages/core-wire/src/views-client-board.ts';
import type { FakeRealtime } from '../support/fake-realtime.ts';
import { hostedStandIn, realtimeOn } from '../support/hosted-stand-in.ts';

const RIVERBEND = { clientId: '11111111-1111-4111-8111-111111111111', name: 'Riverbend Bakery' };
const CORAL = { clientId: '33333333-3333-4333-8333-333333333333', name: 'Coral Coast Yoga' };
const MADE = '55555555-5555-4555-8555-555555555555';

/** A `client.board` row for a client the book holds, with nothing else known about it. */
const boardRow = (one: { readonly clientId: string; readonly name: string }): ClientBoardRow => ({
  ...one,
  industry: null,
  lifecycle: null,
  type: null,
  mainContact: null,
  source: null,
  campaign: null,
  tags: [],
  services: [],
  monthlyValue: null,
  open: 0,
  createdAt: '2026-12-01T00:00:00Z',
});

interface Sent {
  readonly to: string;
  readonly body: Readonly<Record<string, unknown>>;
}

/**
 * Alpha's server: its clients, and `client.create` answered by `create`
 * (applied, refused or never), adding the named client on success. Its live
 * routes answer as a hosted deployment's, over `realtime` (`hosted-stand-in.ts`).
 */
function server(create: 'applied' | 'refused' | 'lost' = 'applied', realtime?: FakeRealtime) {
  const sent: Sent[] = [];
  const clients = [RIVERBEND, CORAL];
  let lost = create === 'lost' ? 1 : 0;
  const rest = ((url: string | URL, init?: RequestInit) => {
    const to = String(url).replace(/^.*\/api\/b\/alpha/u, '');
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Sent['body'];
    sent.push({ to, body });
    if (to === '/client/list') return Promise.resolve(json({ ok: true, clients }));
    if (to === '/client/board') {
      // The server's read orders the book A to Z (core-records clients/client-board.ts).
      const book = clients.toSorted((a, b) => a.name.localeCompare(b.name));
      return Promise.resolve(json({ ok: true, clients: book.map((one) => boardRow(one)) }));
    }
    if (to === '/client/create') {
      if (create === 'refused')
        return Promise.resolve(
          json(
            {
              refused: true,
              code: 'SCOPE_NOT_GRANTED',
              names: [],
              fixes: ['Ask an owner for record:write.'],
            },
            403,
          ),
        );
      if (lost > 0) {
        lost -= 1;
        return Promise.reject(new TypeError('network down'));
      }
      if (!clients.some((each) => each.clientId === MADE))
        clients.push({ clientId: MADE, name: String(body['name']) });
      return Promise.resolve(json({ recordId: MADE, revision: null, detail: { clientId: MADE } }));
    }
    return new Promise<Response>(() => {});
  }) as (url: string | URL, init?: RequestInit) => Promise<Response>;
  const hosted = hostedStandIn(rest, realtime);
  const { fetch } = hosted;
  return {
    fetch,
    sent,
    joined: hosted.joined,
    remote: async () => {
      clients.push({ clientId: MADE, name: 'Added elsewhere' });
      await hosted.changed('clients');
    },
    client: new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch }),
  };
}

const live: Mounted[] = [];
afterEach(async () => {
  for (const page of live.splice(0)) {
    // eslint-disable-next-line no-await-in-loop -- one act() scope at a time
    await page.unmount();
  }
});

const names = (page: Mounted): string[] =>
  page.all('.clbook__list .clbook__name').map((each) => each.textContent ?? '');

async function screen(api: ReturnType<typeof server>): Promise<Mounted> {
  const page = await mount(<ClientsScreen client={api.client} grantKey="alpha:ada" />);
  live.push(page);
  await settle();
  return page;
}

async function submit(page: Mounted): Promise<void> {
  await page.click('[data-client-add] button[type="submit"]');
  await settle();
}

async function add(page: Mounted, name: string): Promise<void> {
  await page.type('[data-client-add] input', name);
  await submit(page);
}

describe('the application draws the business’s own clients, never a made-up book', () => {
  it('the Clients page lists client.board’s clients in its A to Z order and nothing made up', async () => {
    const api = server();
    const { view } = await open('/clients/', { fetch: api.fetch });
    live.push(view);
    await act(vi.dynamicImportSettled);
    await settle();
    expect(api.sent.map((one) => one.to)).toContain('/client/board');
    expect(
      view.all('[data-client-board] .clientboard__name').map((each) => each.textContent ?? ''),
    ).toStrictEqual(['Coral Coast Yoga', 'Riverbend Bakery']);
    const text = view.find('[data-client-board]')?.textContent ?? '';
    expect(text).not.toContain('Sample data');
    expect(view.find('[data-client-board] [data-provenance="mock"]')).toBeNull();
  });
});

it('a remote committed change refreshes the open book without replacing a lost-save draft or retry id', async () => {
  const realtime = realtimeOn();
  onTestFinished(realtime.stop);
  const api = server('lost', realtime.fake);
  const page = await screen(api);
  await api.joined();
  await add(page, 'Unsent local client');
  const input = page.find('[data-client-add] input');
  expect(names(page)).not.toContain('Added elsewhere');
  await api.remote();
  expect(names(page)).toContain('Added elsewhere');
  expect(page.find('[data-client-add] input')).toBe(input);
  expect((input as HTMLInputElement).value).toBe('Unsent local client');
  await submit(page);
  const creates = api.sent.filter((one) => one.to === '/client/create');
  expect(creates).toHaveLength(2);
  expect(creates[1]?.body['operationId']).toBe(creates[0]?.body['operationId']);
});

describe('Add client', () => {
  it('creates the client through client.create, and the list then names it', async () => {
    const api = server();
    const page = await screen(api);
    await add(page, '  Northgate Plumbing ');
    const creates = api.sent.filter((one) => one.to === '/client/create');
    expect(creates).toHaveLength(1);
    expect(creates[0]?.body).toMatchObject({ name: 'Northgate Plumbing' });
    expect(names(page)).toStrictEqual([
      'Coral Coast Yoga',
      'Northgate Plumbing',
      'Riverbend Bakery',
    ]);
    expect((page.find('[data-client-add] input') as HTMLInputElement | null)?.value).toBe('');
  });

  it('a refusal is quoted in the server’s words and adds nothing', async () => {
    const api = server('refused');
    const page = await screen(api);
    await add(page, 'Northgate Plumbing');
    expect(page.find('[data-client-add] [role="alert"]')?.textContent).toContain(
      'Ask an owner for record:write.',
    );
    expect(names(page)).toStrictEqual(['Coral Coast Yoga', 'Riverbend Bakery']);
  });

  it('a create whose answer was lost is retried under the same operation id', async () => {
    const api = server('lost');
    const page = await screen(api);
    await add(page, 'Northgate Plumbing');
    await submit(page);
    const creates = api.sent.filter((one) => one.to === '/client/create');
    expect(creates).toHaveLength(2);
    expect(creates[1]?.body['operationId']).toBe(creates[0]?.body['operationId']);
    expect(names(page)).toContain('Northgate Plumbing');
  });
});

interface Held {
  readonly resolve: () => void;
  readonly reject: () => void;
}

/** Two businesses' books, and every `client.create` held until the test answers or loses it. */
function twoBusinesses() {
  const sent: (Sent & { readonly business: string })[] = [];
  const held: Held[] = [];
  const books: Record<string, { clientId: string; name: string }[]> = {
    alpha: [RIVERBEND],
    bravo: [CORAL],
  };
  const fetch = ((url: string | URL, init?: RequestInit) => {
    const [, business = '?', to = ''] = /\/api\/b\/(\w+)(\/.*)$/u.exec(String(url)) ?? [];
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Sent['body'];
    sent.push({ business, to, body });
    if (to === '/client/list')
      return Promise.resolve(json({ ok: true, clients: books[business] ?? [] }));
    if (to === '/client/create')
      return new Promise<Response>((resolve, reject) => {
        held.push({
          resolve: () =>
            resolve(json({ recordId: MADE, revision: null, detail: { clientId: MADE } })),
          reject: () => reject(new TypeError('network down')),
        });
      });
    return new Promise<Response>(() => {});
  }) as unknown as typeof globalThis.fetch;
  const clientFor = (businessKey: string) =>
    new OperationsClient({ origin: '', businessKey, signedIn: true, fetch });
  return { sent, held, clientFor };
}

/** Let a held create answer, or lose it, and let what follows land. */
async function release(held: Held | undefined, how: 'resolve' | 'reject'): Promise<void> {
  await act(async () => {
    held?.[how]();
    await Promise.resolve();
  });
  for (let pass = 0; pass < 4; pass += 1) {
    // eslint-disable-next-line no-await-in-loop -- one answer after another
    await settle();
  }
}

describe('Add client across a business switch and an edited name', () => {
  it('a create that lands after a business switch leaves the new business’s book and typed name alone', async () => {
    const api = twoBusinesses();
    const page = await mount(
      <ClientsScreen client={api.clientFor('alpha')} grantKey="alpha:ada" />,
    );
    live.push(page);
    await settle();
    await add(page, 'Switch Race Roofing');
    await page.render(<ClientsScreen client={api.clientFor('bravo')} grantKey="bravo:ada" />);
    await settle();
    await page.type('[data-client-add] input', 'Typed In Bravo');
    await release(api.held.shift(), 'resolve');
    expect(
      api.sent.filter((one) => one.to === '/client/create').map((one) => one.business),
    ).toStrictEqual(['alpha']);
    expect((page.find('.readstate') as HTMLElement | null)?.dataset['outcome']).toBe('ready');
    expect(names(page)).toStrictEqual(['Coral Coast Yoga']);
    expect((page.find('[data-client-add] input') as HTMLInputElement | null)?.value).toBe(
      'Typed In Bravo',
    );
  });

  it('a name edited after a lost answer and typed back is the same attempt, under its first operation id', async () => {
    const api = twoBusinesses();
    const page = await mount(
      <ClientsScreen client={api.clientFor('alpha')} grantKey="alpha:ada" />,
    );
    live.push(page);
    await settle();
    await add(page, 'Edited Back Electrical');
    await release(api.held.shift(), 'reject');
    await add(page, 'Edited Back Electrical Co');
    await release(api.held.shift(), 'reject');
    await add(page, 'Edited Back Electrical');
    const ids = api.sent
      .filter((one) => one.to === '/client/create')
      .map((one) => String(one.body['operationId']));
    expect(ids).toHaveLength(3);
    expect(ids[1]).not.toBe(ids[0]);
    expect(ids[2]).toBe(ids[0]);
  });
});
