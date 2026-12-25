// SPDX-License-Identifier: AGPL-3.0-only
//
// A server stand-in for the client card on the Clients panel: one client in
// the book, its record, its open tasks, the reader's keys and the book's
// industries, with `record.update` answered by the test. Every name and
// address is made up.

import { ClientsScreen } from '../../apps/web/src/screens/Clients.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';
import type { FakeRealtime } from '../support/fake-realtime.ts';
import { hostedStandIn } from '../support/hosted-stand-in.ts';

export const CLIENT = { clientId: '7a3c1f0e-0000-4000-8000-000000000021', name: 'Meridian Dental' };
export const XERO_ID = '6d0f1c3a-1b2c-4d5e-8f90-0a1b2c3d4e5f';

const field = (key: string, label: string, format: string, value: unknown = null) => ({
  key,
  label,
  format,
  value,
});

/** The made-up record at `revision`, the client type's fields in its layout, with `values` set. */
export function recordAt(revision: number, values: Readonly<Record<string, unknown>> = {}) {
  const at = (key: string): unknown => values[key] ?? null;
  return {
    ok: true,
    record: {
      recordId: CLIENT.clientId,
      name: CLIENT.name,
      revision,
      archived: values['archived'] === true,
      fields: [
        field('trading_name', 'Trading name', 'text', at('trading_name')),
        field('legal_name', 'Legal name', 'text', at('legal_name')),
        field('abn', 'ABN', 'abn', at('abn')),
        field('industry', 'Industry', 'text', at('industry')),
        field('address', 'Address', 'long_text', at('address')),
        field('website', 'Website', 'url', at('website')),
        field('phone', 'Phone', 'phone', at('phone')),
        { ...field('billing_email', 'Billing email', 'email', at('billing_email')), history: [] },
        field('client_type', 'Type', 'text', at('client_type')),
        field('package', 'Package', 'text', at('package')),
        field('client_since', 'Client since', 'date', at('client_since')),
        field('onboarded', 'Onboarded', 'date', at('onboarded')),
        { ...field('owner', 'Owner', 'person', at('owner')), history: [] },
        field('tier', 'Tier', 'text', at('tier')),
        {
          ...field('lifecycle', 'Lifecycle', 'text', at('lifecycle')),
          history: (values['lifecycle_history'] as unknown[] | undefined) ?? [],
        },
        field('source', 'Source', 'text', at('source')),
        field('monthly_value', 'Monthly value', 'money', at('monthly_value')),
        field('referral_partner', 'Referral partner', 'text', at('referral_partner')),
      ],
      externalIds: (values['xero'] as boolean | undefined)
        ? [{ system: 'xero', sourceId: XERO_ID, verified: false, setAt: '2026-12-08T02:00:00Z' }]
        : [],
    },
    contacts: [],
    services: (values['services'] as { recordId: string; name: string }[] | undefined) ?? [],
    tags: (values['tags'] as { recordId: string; name: string }[] | undefined) ?? [],
    brandVoiceRecordId: null,
  };
}

export const MERIDIAN = {
  industry: 'Dental',
  website: 'https://meridiandental.example.com.au/',
  client_type: 'Retainer',
  package: 'Scale',
  monthly_value: 2700,
  client_since: '2025-03-01',
  abn: '12100000691',
  legal_name: 'Meridian Dental Pty Ltd',
  services: [
    { recordId: 's-seo', name: 'SEO retainers' },
    { recordId: 's-ads', name: 'Google Ads mgmt' },
  ],
};

export const todo = (key: string, title: string, due: string | null) => ({
  id: `t-${key}`,
  key,
  title,
  state: null,
  assignee: null,
  due,
  priority: null,
  completedAt: null,
  revision: 1,
  tags: [],
  waitingComments: 0,
  category: null,
  whoseMove: 'Team',
});

/** Three open tasks under the client: one undated, the soonest due second. */
export const TODOS = [
  todo('T-12', 'Write the July report', '2026-12-18'),
  todo('T-9', 'Fix the booking form', '2026-12-15'),
  todo('T-14', 'Plan the next quarter', null),
];

export interface Stand {
  readonly client: OperationsClient;
  readonly sent: { readonly path: string; readonly body: Record<string, unknown> }[];
  /** The tab's first Realtime join (and its first re-read) landed. */
  joined(): Promise<void>;
  /** One committed change on `topic`, heard as a hosted tab hears it. */
  changed(topic: string): Promise<void>;
}

/** A read refused with this code. */
export type RefusalCode = 'SCOPE_NOT_GRANTED' | 'QUOTA_EXCEEDED';

export interface StandOptions {
  readonly record: () => unknown;
  readonly onUpdate?: (body: Record<string, unknown>) => Response | Promise<Response>;
  /** The client's open tasks, or a refusal when null. */
  readonly todos?: readonly unknown[] | null | (() => readonly unknown[] | RefusalCode);
  /** The reader's keys as `collection:action`. */
  readonly keys?: readonly string[];
  /** The book's clients, beside this one, by name and industry. */
  readonly book?: readonly { readonly name: string; readonly industry: string | null }[];
}

const REFUSED = { refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: ['Not yours.'] };

export function standIn(options: StandOptions, realtime?: FakeRealtime): Stand {
  const sent: Stand['sent'] = [];
  const book = [
    { ...CLIENT, industry: 'Dental' },
    ...(options.book ?? []).map((each, at) => ({
      clientId: `7a3c1f0e-0000-4000-8000-0000000001${String(at).padStart(2, '0')}`,
      name: each.name,
      industry: each.industry,
    })),
  ];
  const answer = (path: string, body: Record<string, unknown>): Response | Promise<Response> => {
    if (path.endsWith('/client/list')) return json({ ok: true, clients: book });
    if (path.endsWith('/record/get')) return json(options.record());
    if (path.endsWith('/team/list')) return json({ ok: true, you: 'p-ada', people: [] });
    if (path.endsWith('/task/todos')) {
      const todos = typeof options.todos === 'function' ? options.todos() : options.todos;
      if (todos === null) return json(REFUSED, 403);
      if (typeof todos === 'string')
        return json({ ...REFUSED, code: todos }, todos === 'QUOTA_EXCEEDED' ? 429 : 403);
      return json({ ok: true, todos: todos ?? TODOS });
    }
    if (path.endsWith('/session/capabilities')) {
      const grants = (options.keys ?? ['record:read']).map((key) => {
        const [collection, action] = key.split(':');
        return { collection, action };
      });
      return json({ ok: true, personId: 'p-ada', businessKey: 'alpha', grants });
    }
    if (path.endsWith('/record/update')) return options.onUpdate?.(body) ?? json({ ok: true });
    return new Response('{}', { status: 404 });
  };
  const hosted = hostedStandIn(async (url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    return await answer(new URL(String(url)).pathname, body);
  }, realtime);
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (url, init) => {
      const path = new URL(String(url)).pathname;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      sent.push({ path, body });
      return await hosted.fetch(url, init);
    },
  });
  return { client, sent, joined: hosted.joined, changed: hosted.changed };
}

/** The Clients panel with the client's card open. */
export async function openCard(
  stand: Stand,
  live: Mounted[],
  grantKey = 'alpha:ada',
): Promise<Mounted> {
  const page = await mount(<ClientsScreen client={stand.client} grantKey={grantKey} />);
  live.push(page);
  await settle();
  await page.click(`[aria-label="Open ${CLIENT.name}'s record"]`);
  await settle();
  return page;
}

export const updatesOf = (stand: Stand) =>
  stand.sent.filter((each) => each.path.endsWith('/record/update'));
