// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// A client record no longer shows or changes its services or its package (the
// owner moved both to tags, 17 December 2026): the record view draws no
// Services section and no service control, asks no `service.list`, and a save
// of the facts sends neither the services nor the package, so what is stored
// stays as it is. The list and panel are checked in `client-services-card.test.tsx`.
// Last, the card's open tasks when one changes elsewhere (#3356).
// A server stand-in answers; every name is made up.

import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { FLOOR_MS } from '../../apps/web/src/data/live.ts';
import { ClientsScreen } from '../../apps/web/src/screens/Clients.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';
import { realtimeOn } from '../support/hosted-stand-in.ts';
import {
  MERIDIAN,
  openCard,
  recordAt,
  standIn as cardStandIn,
  todo,
  type RefusalCode,
  TODOS,
} from './client-card-world.tsx';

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
      externalIds: [],
      fields: [
        { key: 'abn', label: 'ABN', format: 'abn', value: null },
        { key: 'package', label: 'Package', format: 'text', value: 'Scale' },
        { key: 'monthly_value', label: 'Monthly value', format: 'money', value: 2700 },
      ],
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
    '/record/update': () => ({ ok: true, recordId: CLIENT.clientId, revision: 3 }),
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

async function opened(stand: Stand): Promise<Mounted> {
  const page = await mount(<ClientsScreen client={stand.client} grantKey="alpha:ada" />);
  await settle();
  await page.click(`[aria-label="Open ${CLIENT.name}'s record"]`);
  await settle();
  return page;
}

const writes = (stand: Stand) =>
  stand.sent.filter((each) => /\/record\/(link|unlink|create|update)$/u.test(each.path));

describe('a client record and its services', () => {
  it('draws no Services section or service control, and asks no service list', async () => {
    const stand = standIn(() => recordWith([SEO, HOSTING]));
    const page = await opened(stand);
    expect(page.find('[data-client-record] [data-client-services]')).toBeNull();
    expect(
      page.find('[data-client-record] [data-service-remove], #service-pick, #service-new'),
    ).toBeNull();
    expect(page.find('[data-client-record] [data-field="services"]')).toBeNull();
    expect(page.find('[data-client-record] [data-field="package"]')).toBeNull();
    expect(stand.sent.some((each) => each.path.endsWith('/service/list'))).toBe(false);
  });

  it('a save of the facts sends only the changed line: never the services, the package or its value', async () => {
    const stand = standIn(() => recordWith([SEO, HOSTING]));
    const page = await opened(stand);
    await page.click(`[aria-label="Edit ${CLIENT.name}'s facts"]`);
    await page.click('.clcard__more > button');
    await page.type('#client-field-abn', '12100000691');
    await page.click('[data-client-edit] button[type="submit"]');
    await settle();
    expect(
      writes(stand).map((each) => [each.path.split('/').slice(-2).join('.'), each.body]),
    ).toEqual([
      [
        'record.update',
        expect.objectContaining({ recordId: CLIENT.clientId, fields: { abn: '12100000691' } }),
      ],
    ]);
  });
});

const wordsOf = (page: Mounted, selector: string): string | undefined =>
  page.host.querySelector(selector)?.textContent?.replaceAll(/\s+/gu, ' ').trim();

/** The client's card over a live channel; `answers` is what its open tasks answer next. */
async function liveTasks(first: readonly unknown[] | RefusalCode) {
  const realtime = realtimeOn();
  let answer = first;
  const stand = cardStandIn(
    { record: () => recordAt(3, MERIDIAN), todos: () => answer },
    realtime.fake,
  );
  const page = await openCard(stand, []);
  await stand.joined();
  return {
    page,
    count: () => wordsOf(page, '[data-open-count]'),
    asked: () => stand.sent.filter((each) => each.path.endsWith('/task/todos')).length,
    answers: async (next: readonly unknown[] | RefusalCode) => {
      answer = next;
      await stand.changed('board');
      await settle();
    },
    tick: async () => {
      await act(() => vi.advanceTimersByTimeAsync(FLOOR_MS));
      await settle();
    },
    end: async () => {
      await page.unmount();
      realtime.stop();
    },
  };
}

// oxlint-disable-next-line max-lines-per-function -- the group owns four answers of one read
describe("a client card's open tasks when one changes elsewhere", () => {
  it('a task changed elsewhere moves the open count and Next up, never blank between', async () => {
    const at = await liveTasks(TODOS);
    try {
      expect(at.count()).toBe('3');
      const drawn: (string | undefined)[] = [];
      const watch = new MutationObserver(() => drawn.push(at.count()));
      watch.observe(at.page.host, { childList: true, subtree: true, characterData: true });
      await at.answers([...TODOS, todo('T-20', 'Call the printer', '2026-12-14')]);
      watch.disconnect();
      expect(at.count()).toBe('4');
      expect(wordsOf(at.page, '.clcard__nextv')).toContain('Call the printer');
      expect(drawn).not.toContain(undefined);
    } finally {
      await at.end();
    }
  });

  it('"too busy" passes: the count comes back by itself with the next answer', async () => {
    const at = await liveTasks(TODOS);
    try {
      await at.answers('QUOTA_EXCEEDED');
      expect(at.count()).toBeUndefined();
      await at.answers(TODOS.slice(1));
      expect(at.count()).toBe('2');
    } finally {
      await at.end();
    }
  });

  it('access taken away takes the count and Next up with it', async () => {
    const at = await liveTasks(TODOS);
    try {
      await at.answers('SCOPE_NOT_GRANTED');
      expect(at.count()).toBeUndefined();
      expect(at.page.host.querySelector('[data-next-up]')).toBeNull();
    } finally {
      await at.end();
    }
  });

  it("a reader refused the client's tasks is not asked again", async () => {
    const at = await liveTasks('SCOPE_NOT_GRANTED');
    try {
      const asked = at.asked();
      await at.answers(TODOS);
      await at.tick();
      expect(at.asked()).toBe(asked);
      expect(at.count()).toBeUndefined();
    } finally {
      await at.end();
    }
  });
});
