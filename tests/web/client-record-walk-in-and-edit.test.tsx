// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* eslint-disable max-lines-per-function -- one suite on one stand-in, its cases in order */
//
// #2642 (MP-7-7, MP-7-8; CS-7.7): from the Clients panel a client's name opens
// its record, drawn field by field in the layout `record.get` answers, each by
// its format; Edit opens every box, Save sends only the lines that changed as
// one `record.update` against the revision read, and a refusal is quoted in
// the server's words naming the field. An archived client's record offers no
// Edit, and a business or person switch (a new grant key) drops the record
// from the screen. A server stand-in answers; every name is made up.

import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { ClientsScreen } from '../../apps/web/src/screens/Clients.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';

const CLIENT = { clientId: '7a3c1f0e-0000-4000-8000-000000000001', name: 'Harbour Physio' };

const field = (key: string, label: string, format: string, value: unknown = null) => ({
  key,
  label,
  format,
  value,
});

function recordAt(revision: number, values: Readonly<Record<string, unknown>> = {}) {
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

interface Stand {
  readonly client: OperationsClient;
  readonly sent: { readonly path: string; readonly body: Record<string, unknown> }[];
  invalidate(topic: string): void;
}

/** A server: one client in the book, its record, and `record.update` answered by `onUpdate`. */
function standIn(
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

const live: Mounted[] = [];
afterEach(async () => {
  for (const page of live.splice(0)) {
    // eslint-disable-next-line no-await-in-loop -- one act() scope at a time
    await page.unmount();
  }
});

async function opened(stand: Stand, grantKey = 'alpha:ada', at?: string): Promise<Mounted> {
  const page = await mount(<ClientsScreen client={stand.client} grantKey={grantKey} at={at} />);
  live.push(page);
  await settle();
  await page.click(`[aria-label="Open ${CLIENT.name}'s record"]`);
  await settle();
  return page;
}

describe('a client record on the Clients panel', () => {
  it('a remote revision preserves an unsent edit and its original revision and lost-save retry id', async () => {
    let revision = 3;
    const stand = standIn(
      () =>
        recordAt(revision, { referral_partner: revision === 3 ? 'First value' : 'Remote value' }),
      () => new Response('{}', { status: 503 }),
    );
    const page = await opened(stand);
    await page.click('[data-client-record] button.btn--secondary');
    await page.type('#client-field-referral_partner', 'Local unsent value');
    const input = page.find('#client-field-referral_partner');
    await page.click('[data-client-edit] button[type="submit"]');
    await settle();
    revision = 4;
    const reads = () => stand.sent.filter((each) => each.path.endsWith('/record/get')).length;
    const before = reads();
    await act(async () => {
      stand.invalidate(`client:${CLIENT.clientId}`);
      await settle();
    });
    expect(reads()).toBe(before + 1);
    expect(page.find('#client-field-referral_partner')).toBe(input);
    expect((input as HTMLInputElement).value).toBe('Local unsent value');
    await page.click('[data-client-edit] button[type="submit"]');
    await settle();
    const updates = stand.sent.filter((each) => each.path.endsWith('/record/update'));
    expect(updates).toHaveLength(2);
    expect(updates.map((each) => each.body['expectedRevision'])).toEqual([3, 3]);
    expect(updates[1]?.body['operationId']).toBe(updates[0]?.body['operationId']);
    await page.click('[data-client-edit] .form__actions button[type="button"]');
    await settle();
    expect(page.find('[data-field="referral_partner"] dd')?.textContent).toBe('Remote value');
  });

  it('a remote archive withdraws the editor and its unsent changes', async () => {
    let archived = false;
    const stand = standIn(() => recordAt(3, { archived }));
    const page = await opened(stand);
    await page.click('[data-client-record] button.btn--secondary');
    await page.type('#client-field-referral_partner', 'Local unsent value');
    archived = true;
    await act(async () => {
      stand.invalidate(`client:${CLIENT.clientId}`);
      await settle();
    });
    expect(page.find('[data-client-edit]')).toBeNull();
    expect(page.text()).toContain('This client is archived');
    expect(stand.sent.filter((each) => each.path.endsWith('/record/update'))).toEqual([]);
  });

  it("a client's name opens its record, each field drawn by its format, a field the type adds among them", async () => {
    const stand = standIn(() =>
      recordAt(3, {
        abn: '12100000691',
        website: 'https://harbour.example.com.au',
        referral_partner: 'Northside GP',
      }),
    );
    const page = await opened(stand);
    expect(page.find('[data-client-record] h2')?.textContent).toBe(CLIENT.name);
    expect(page.find('[data-field="abn"] dd')?.textContent).toBe('12 100 000 691');
    const link = page.find('[data-field="website"] a');
    expect(link?.getAttribute('href')).toBe('https://harbour.example.com.au');
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(page.find('[data-field="billing_email"] dd')?.textContent).toBe('Not set');
    expect(page.find('[data-field="referral_partner"] dd')?.textContent).toBe('Northside GP');
  });

  it('Save sends only the changed lines as one record.update at the revision read', async () => {
    let revision = 3;
    const stand = standIn(
      () => recordAt(revision, { abn: '12100000691' }),
      () => {
        revision = 4;
        return json({ ok: true, recordId: CLIENT.clientId, revision: 4 });
      },
    );
    const page = await opened(stand);
    await page.click('[data-client-record] button.btn--secondary');
    await page.type('#client-field-billing_email', 'accounts@example.com');
    await page.type('#client-field-abn', '');
    await page.click('[data-client-edit] button[type="submit"]');
    await settle();
    const updates = stand.sent.filter((each) => each.path.endsWith('/record/update'));
    expect(updates).toHaveLength(1);
    expect(updates[0]?.body).toMatchObject({
      recordId: CLIENT.clientId,
      expectedRevision: 3,
      fields: { billing_email: 'accounts@example.com', abn: null },
    });
    expect(page.find('[data-client-edit]')).toBeNull();
  });

  it("a refused save is quoted in the server's words, naming the field, and the boxes stay", async () => {
    const stand = standIn(
      () => recordAt(3),
      () =>
        json(
          {
            refused: true,
            code: 'FIELD_VALUE_INVALID',
            names: ['abn'],
            fixes: [
              'Send the 11-digit ABN the business register shows; this one fails its check digit.',
            ],
          },
          422,
        ),
    );
    const page = await opened(stand);
    await page.click('[data-client-record] button.btn--secondary');
    await page.type('#client-field-abn', '12 100 000 692');
    await page.click('[data-client-edit] button[type="submit"]');
    await settle();
    expect(page.find('[role="alert"]')?.textContent).toContain('FIELD_VALUE_INVALID (abn)');
    expect(page.find('[role="alert"]')?.textContent).toContain('check digit');
    expect((page.find('#client-field-abn') as HTMLInputElement | null)?.value).toBe(
      '12 100 000 692',
    );
  });

  it('Cancel discards the typed lines: nothing is sent and the record reads as it was', async () => {
    const stand = standIn(() => recordAt(3, { referral_partner: 'Northside GP' }));
    const page = await opened(stand);
    await page.click('[data-client-record] button.btn--secondary');
    await page.type('#client-field-referral_partner', 'Southside GP');
    await page.click('[data-client-edit] .form__actions button[type="button"]');
    await settle();
    expect(stand.sent.filter((each) => each.path.endsWith('/record/update'))).toEqual([]);
    expect(page.find('[data-client-edit]')).toBeNull();
    expect(page.find('[data-field="referral_partner"] dd')?.textContent).toBe('Northside GP');
  });

  it('an archived client reads and offers no Edit', async () => {
    const page = await opened(standIn(() => recordAt(3, { archived: true })));
    expect(page.text()).toContain('This client is archived');
    expect(page.find('[data-client-record] button.btn--secondary')).toBeNull();
  });

  it("a business or person switch drops the record: nothing of this client's facts stays on screen", async () => {
    const stand = standIn(() => recordAt(3, { referral_partner: 'Northside GP' }));
    const page = await opened(stand);
    expect(page.text()).toContain('Northside GP');
    await page.render(<ClientsScreen client={stand.client} grantKey="bravo:bea" />);
    expect(page.find('[data-client-record]')).toBeNull();
    expect(page.text()).not.toContain('Northside GP');
  });

  it('a yes-or-no field the business adds saves as true or false, not as text', async () => {
    const stand = standIn(
      () => recordAt(3, { priority_client: false }),
      () => json({ ok: true, recordId: CLIENT.clientId, revision: 4 }),
    );
    const page = await opened(stand);
    expect(page.find('[data-field="priority_client"] dd')?.textContent).toBe('No');
    await page.click('[data-client-record] button.btn--secondary');
    await page.choose('#client-field-priority_client', 'true');
    await page.click('[data-client-edit] button[type="submit"]');
    await settle();
    const updates = stand.sent.filter((each) => each.path.endsWith('/record/update'));
    expect(updates.map((each) => each.body['fields'])).toEqual([{ priority_client: true }]);
  });

  it('while a save is on its way the boxes take no typing, so nothing typed after it is lost', async () => {
    const held: { answer?: (response: Response) => void } = {};
    const stand = standIn(
      () => recordAt(3, { referral_partner: 'Northside GP' }),
      async () =>
        await new Promise<Response>((resolve) => {
          held.answer = resolve;
        }),
    );
    const page = await opened(stand);
    await page.click('[data-client-record] button.btn--secondary');
    await page.type('#client-field-referral_partner', 'Southside GP');
    await page.click('[data-client-edit] button[type="submit"]');
    await settle();
    expect(page.find('#client-field-referral_partner')?.matches(':disabled')).toBe(true);
    held.answer?.(json({ ok: true, recordId: CLIENT.clientId, revision: 4 }));
    await settle();
    expect(page.find('[data-client-edit]')).toBeNull();
  });

  it('the panel opened at another client drops the record open before, and its unsaved lines', async () => {
    const stand = standIn(() => recordAt(3, { referral_partner: 'Northside GP' }));
    const page = await opened(stand);
    await page.click('[data-client-record] button.btn--secondary');
    await page.type('#client-field-referral_partner', 'Unsaved line');
    const other = '7a3c1f0e-0000-4000-8000-000000000003';
    await page.render(<ClientsScreen client={stand.client} grantKey="alpha:ada" at={other} />);
    await settle();
    expect(page.find('[data-client-record]')).toBeNull();
    expect(page.find('[data-client-edit]')).toBeNull();
    expect(page.text()).not.toContain('Northside GP');
  });
});
