// SPDX-License-Identifier: AGPL-3.0-only
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { json } from './mp-2-1-support.tsx';
import type { FakeRealtime } from '../support/fake-realtime.ts';
import { hostedStandIn } from '../support/hosted-stand-in.ts';

export const CLIENT = { clientId: '7a3c1f0e-0000-4000-8000-000000000001', name: 'Harbour Physio' };

const field = (key: string, label: string, format: string, value: unknown = null) => ({
  key,
  label,
  format,
  value,
});

export function recordAt(revision: number, values: Readonly<Record<string, unknown>> = {}) {
  return {
    ok: true,
    record: {
      recordId: CLIENT.clientId,
      name: CLIENT.name,
      revision,
      archived: values['archived'] === true,
      fields: [
        field('abn', 'ABN', 'abn', values['abn'] ?? null),
        field('website', 'Website', 'url', values['website'] ?? null),
        {
          ...field('billing_email', 'Billing email', 'email', values['billing_email'] ?? null),
          history: [],
        },
        field('referral_partner', 'Referral partner', 'text', values['referral_partner'] ?? null),
        field('priority_client', 'Priority client', 'flag', values['priority_client'] ?? null),
      ],
    },
    contacts: [],
    services: [],
  };
}

export interface Stand {
  readonly client: OperationsClient;
  readonly sent: { readonly path: string; readonly body: Record<string, unknown> }[];
  /** The tab's first Realtime join (and its first re-read) landed. */
  joined(): Promise<void>;
  /** One committed change on `topic` heard as a hosted tab hears it (`hosted-stand-in.ts`). */
  changed(topic: string): Promise<void>;
}

/**
 * A server: one client in the book, its record, and `record.update` answered by
 * `onUpdate`. Its live routes answer as a hosted deployment's, over `realtime`.
 */
export function standIn(
  record: () => unknown,
  onUpdate: (body: Record<string, unknown>) => Response | Promise<Response> = () =>
    json({ ok: true }),
  realtime?: FakeRealtime,
  /** Any other write, by the end of its path; none given is not found. */
  onWrite?: (path: string, body: Record<string, unknown>) => Response | Promise<Response>,
): Stand {
  const sent: Stand['sent'] = [];
  const hosted = hostedStandIn(async (url, init) => {
    const path = new URL(String(url)).pathname;
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    return path.endsWith('/client/list')
      ? json({ ok: true, clients: [CLIENT] })
      : path.endsWith('/record/get')
        ? json(record())
        : path.endsWith('/team/list')
          ? json({ ok: true, people: [] })
          : path.endsWith('/record/update')
            ? await onUpdate(body)
            : path.includes('/record/') && onWrite !== undefined
              ? await onWrite(path, body)
              : new Response('{}', { status: 404 });
  }, realtime);
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (url, init) => {
      const path = new URL(String(url)).pathname;
      sent.push({ path, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
      return await hosted.fetch(url, init);
    },
  });
  return { client, sent, joined: hosted.joined, changed: hosted.changed };
}
