// SPDX-License-Identifier: AGPL-3.0-only
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { json } from './mp-2-1-support.tsx';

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
  invalidate(topic: string): void;
}

/** A server: one client in the book, its record, and `record.update` answered by `onUpdate`. */
export function standIn(
  record: () => unknown,
  onUpdate: (body: Record<string, unknown>) => Response | Promise<Response> = () =>
    json({ ok: true }),
): Stand {
  const sent: Stand['sent'] = [];
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (url, init) => {
      const path = new URL(String(url)).pathname;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      sent.push({ path, body });
      if (path.endsWith('/live'))
        return Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(c) {
                stream = c;
              },
            }),
          ),
        );
      const answer = path.endsWith('/client/list')
        ? json({ ok: true, clients: [CLIENT] })
        : path.endsWith('/record/get')
          ? json(record())
          : path.endsWith('/team/list')
            ? json({ ok: true, people: [] })
            : path.endsWith('/record/update')
              ? onUpdate(body)
              : new Response('{}', { status: 404 });
      return Promise.resolve(answer);
    },
  });
  return {
    client,
    sent,
    invalidate(topic) {
      stream?.enqueue(new TextEncoder().encode(`event: invalidate\ndata: ${topic}\n\n`));
    },
  };
}
