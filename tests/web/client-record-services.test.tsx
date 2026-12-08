// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* eslint-disable max-lines-per-function -- one suite on one stand-in, its cases in order */
//
// A client record shows its services (CS-7.7, R-CRM-4): the record view lists
// them as `record.get` answers and offers the business's services from
// `service.list` alone. Their writes go through the record view's own
// operations client, each with its operation id, and after an applied write
// (a service made whose link's answer is lost included) the record and the
// business's services read again. An archived client's
// services read with no control, and a business or person switch drops them
// from the screen. A server stand-in answers; every name is made up.

import { afterEach, describe, expect, it } from 'vitest';
import { ClientsScreen } from '../../apps/web/src/screens/Clients.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';

const CLIENT = { clientId: '7a3c1f0e-0000-4000-8000-000000000002', name: 'Meridian Dental' };
const SEO = { recordId: '7a3c1f0e-0000-4000-8000-0000000005e0', name: 'SEO' };
const HOSTING = { recordId: '7a3c1f0e-0000-4000-8000-0000000005e2', name: 'Hosting' };
const MADE = { recordId: '7a3c1f0e-0000-4000-8000-0000000005e3', name: 'Websites' };

function recordWith(services: readonly unknown[], archived = false) {
  return {
    ok: true,
    record: {
      recordId: CLIENT.clientId,
      name: CLIENT.name,
      revision: 2,
      archived,
      fields: [{ key: 'abn', label: 'ABN', format: 'abn', value: null }],
    },
    contacts: [],
    services,
  };
}

interface Stand {
  readonly client: OperationsClient;
  readonly sent: { readonly path: string; readonly body: Record<string, unknown> }[];
}

/**
 * A server: one client, its record, the business's services, and each write
 * applied; a path in `lost` is applied but its answer never comes back.
 */
function standIn(record: () => unknown, lost: readonly string[] = []): Stand {
  const sent: Stand['sent'] = [];
  const answers: Readonly<Record<string, () => unknown>> = {
    '/client/list': () => ({ ok: true, clients: [CLIENT] }),
    '/record/get': record,
    '/team/list': () => ({ ok: true, people: [] }),
    '/service/list': () => ({ ok: true, services: [HOSTING, SEO] }),
    '/record/link': () => ({ ok: true, detail: { linked: true } }),
    '/record/create': () => ({ ok: true, detail: { recordId: MADE.recordId, type: 'service' } }),
  };
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (url, init) => {
      const path = new URL(String(url)).pathname;
      sent.push({ path, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
      if (lost.some((end) => path.endsWith(end))) {
        return Promise.reject(new Error('The connection dropped.'));
      }
      const answer = Object.entries(answers).find(([end]) => path.endsWith(end))?.[1];
      try {
        return Promise.resolve(
          answer === undefined ? new Response('{}', { status: 404 }) : json(answer()),
        );
      } catch (error) {
        // An answer that throws is one that never came back.
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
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
  return page;
}

const serviceRows = (page: Mounted): (string | undefined)[] =>
  page
    .all('[data-client-record] [data-service]')
    .map((row) => (row as HTMLElement).dataset['service']);

const count = (stand: Stand, end: string): number =>
  stand.sent.filter((each) => each.path.endsWith(end)).length;

describe("a client record's services on the Clients panel", () => {
  it('the record lists its services as record.get answers and offers service.list only', async () => {
    const stand = standIn(() => recordWith([SEO]));
    const page = await opened(stand);
    expect(serviceRows(page)).toEqual([SEO.recordId]);
    expect(count(stand, '/service/list')).toBe(1);
    const offered = page
      .all('#service-pick option')
      .map((option) => (option as HTMLOptionElement).value)
      .filter((value) => value !== '');
    expect(offered).toEqual([HOSTING.recordId]);
  });

  it('Add on the record sends record.link with its operation id, then reads the record and the services again', async () => {
    let services: readonly unknown[] = [SEO];
    const stand = standIn(() => recordWith(services));
    const page = await opened(stand);
    const [records, catalogues] = [count(stand, '/record/get'), count(stand, '/service/list')];
    services = [HOSTING, SEO];
    await page.choose('#service-pick', HOSTING.recordId);
    await page.click('[data-client-record] [data-service-add]');
    await settle();
    const links = stand.sent.filter((each) => each.path.endsWith('/record/link'));
    expect(links).toHaveLength(1);
    expect(links[0]?.body).toMatchObject({
      recordId: CLIENT.clientId,
      serviceRecordId: HOSTING.recordId,
    });
    expect(typeof links[0]?.body['operationId']).toBe('string');
    expect(count(stand, '/record/get')).toBe(records + 1);
    expect(count(stand, '/service/list')).toBe(catalogues + 1);
    expect(serviceRows(page)).toEqual([HOSTING.recordId, SEO.recordId]);
  });

  it("an applied make reads the record and the business's services again, even when its link's answer is lost", async () => {
    const stand = standIn(() => recordWith([SEO]), ['/record/link']);
    const page = await opened(stand);
    const [records, catalogues] = [count(stand, '/record/get'), count(stand, '/service/list')];
    await page.type('#service-new', 'Websites');
    await page.click('[data-client-record] [data-service-make]');
    await settle();
    expect(count(stand, '/record/create')).toBe(1);
    expect(count(stand, '/record/link')).toBe(1);
    expect(page.text()).toContain('The connection dropped.');
    expect(count(stand, '/record/get')).toBe(records + 1);
    expect(count(stand, '/service/list')).toBe(catalogues + 1);
  });

  it("a made service whose link's answer and the record's read again are both lost is only linked on the next Make", async () => {
    let reads = 0;
    const record = () => {
      reads += 1;
      if (reads === 2) throw new Error('The record read dropped.');
      return recordWith([]);
    };
    const stand = standIn(record, ['/record/link']);
    const page = await opened(stand);
    await page.type('#service-new', 'Websites');
    await page.click('[data-client-record] [data-service-make]');
    await settle();
    await page.click('[data-client-record] [data-outcome="unavailable"] button');
    await settle();
    await page.type('#service-new', 'Websites');
    await page.click('[data-client-record] [data-service-make]');
    await settle();
    expect(count(stand, '/record/create')).toBe(1);
    const links = stand.sent.filter((each) => each.path.endsWith('/record/link'));
    expect(links).toHaveLength(2);
    expect(links[1]?.body['serviceRecordId']).toBe(MADE.recordId);
    expect(links[1]?.body['operationId']).toBe(links[0]?.body['operationId']);
  });

  it("an archived client's record lists its services and offers no service control", async () => {
    const page = await opened(standIn(() => recordWith([SEO], true)));
    expect(serviceRows(page)).toEqual([SEO.recordId]);
    for (const control of ['[data-service-remove]', '#service-pick', '#service-new']) {
      expect(page.all(control), control).toHaveLength(0);
    }
  });

  it("a business or person switch drops the client's services from the screen", async () => {
    const stand = standIn(() => recordWith([SEO]));
    const page = await opened(stand);
    expect(serviceRows(page)).toEqual([SEO.recordId]);
    await page.render(<ClientsScreen client={stand.client} grantKey="bravo:bea" />);
    expect(page.find('[data-service]')).toBeNull();
    expect(page.find('#service-pick')).toBeNull();
  });

  it('a record.get answer with no services list is not drawn as a record', async () => {
    const page = await opened(
      standIn(() => {
        const { services: _dropped, ...rest } = recordWith([]);
        return rest;
      }),
    );
    expect(page.text()).toContain('could not read');
    expect(page.find('[data-client-facts]')).toBeNull();
  });
});
