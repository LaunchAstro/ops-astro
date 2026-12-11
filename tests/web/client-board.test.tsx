// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* oxlint-disable no-await-in-loop -- each filter changes the same mounted board in sequence. */
import { act } from 'react';
import { describe, expect, it } from 'vitest';
import { AddClient } from '../../apps/web/src/screens/clients/add-client.tsx';
import { SCREENS } from '../../apps/web/src/screen-registry.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import type { ClientBoardRow } from '../../packages/core-wire/src/views-client-board.ts';
import { mount, settle } from '../surfaces/mount.tsx';
import { json, open } from './mp-2-1-support.tsx';

const clients: readonly ClientBoardRow[] = [
  {
    clientId: '10000000-0000-4000-8000-000000000001',
    name: 'Example Dental',
    industry: 'Dental',
    lifecycle: 'Active',
    type: 'Business',
    mainContact: 'Example Person',
    tags: ['Priority'],
    services: ['SEO'],
    monthlyValue: 2700,
    open: 3,
    createdAt: '2026-12-01T00:00:00Z',
  },
  {
    clientId: '10000000-0000-4000-8000-000000000002',
    name: 'Example Charity',
    industry: 'Charity',
    lifecycle: null,
    type: 'Nonprofit',
    mainContact: null,
    tags: ['Local'],
    services: ['Design'],
    monthlyValue: null,
    open: 0,
    createdAt: '2026-12-01T00:00:00Z',
  },
  {
    clientId: '10000000-0000-4000-8000-000000000003',
    name: 'Example Lead',
    industry: null,
    lifecycle: '  l E aD ',
    type: null,
    mainContact: null,
    tags: [],
    services: [],
    monthlyValue: null,
    open: 0,
    createdAt: '2026-12-01T00:00:00Z',
  },
];

async function board(create?: () => Promise<Response>) {
  const calls: string[] = [];
  const opened: string[] = [];
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (input) => {
      const path = new URL(String(input)).pathname;
      calls.push(path);
      if (path.endsWith('/client/create'))
        return (
          create?.() ??
          Promise.resolve(json({ ok: true, detail: { clientId: clients[0]?.clientId } }))
        );
      return Promise.resolve(json({ ok: true, clients }));
    },
  });
  const page = await mount(
    SCREENS['agency:clients']({
      client,
      grantKey: 'alpha:ada',
      params: {},
      notice: null,
      storage: null,
      navigate: (path) => {
        opened.push(path);
      },
      openPanel: (_id, _beside, place) => {
        opened.push(place);
        return true;
      },
    }),
  );
  await settle();
  return { page, calls, opened };
}

const names = (page: Awaited<ReturnType<typeof board>>['page']) =>
  page.all('.clientboard__name').map((node) => node.textContent);

describe('the Clients board', () => {
  case1();
  case2();
  case3();
  case4();
  case5();
  case6();
  case7();
});

function case1(): void {
  it('draws six columns from one list read and excludes leads regardless of case and whitespace', async () => {
    const { page, calls } = await board();
    expect(page.all('thead th').map((cell) => cell.textContent?.trim())).toEqual([
      'Client',
      'Contact',
      'Tags',
      'Services',
      'Monthly $',
      'Open work',
    ]);
    expect(names(page)).toEqual(['Example Dental', 'Example Charity']);
    expect(page.text()).toContain('Example Person');
    expect(page.text()).toContain('$2,700');
    expect(calls).toEqual(['/api/b/alpha/client/board']);
  });
}

function case2(): void {
  it('search suggests clients, tags, services, types and industries, then explains and clears a reading', async () => {
    const { page } = await board();
    await page.type('[data-board-search]', 'Dent');
    expect(page.find('[role="option"]')?.textContent).toContain('Example Dental');
    await act(() => {
      page
        .find('[data-board-search]')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(names(page)).toEqual(['Example Dental']);
    expect(page.text()).toContain('Reading this as');
    await page.click('.cbd__clear');
    expect(names(page)).toHaveLength(2);
  });
}

function case3(): void {
  it('each facet narrows the table and a search with no match gives the honest sentence', async () => {
    const { page } = await board();
    for (const [kind, value] of [
      ['Tag', 'Priority'],
      ['Service', 'SEO'],
      ['Type', 'Business'],
      ['Industry', 'Dental'],
    ] as const) {
      await page.click('[data-funnel]');
      if (page.find('[data-showall]')?.getAttribute('aria-expanded') === 'false')
        await page.click('[data-showall]');
      await page.click(`[data-add="client-board:${kind.toLowerCase()}:${value}"]`);
      expect(names(page)).toEqual(['Example Dental']);
      await page.click('.cbd__clear');
    }
    await page.type('[data-board-search]', 'unmatched');
    await act(() => {
      page
        .find('[data-board-search]')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(page.text()).toContain('No client matches that.');
    expect(page.text()).toContain('Drop a filter to widen the book.');
  });
}

function case4(): void {
  it('opens a row and a newly created client in the side panel', async () => {
    const { page, opened } = await board();
    await page.click('tbody tr');
    expect(opened).toEqual([`/clients/?client=${clients[0]?.clientId}&view=card`]);
    await page.click('.clientboard__tabs button');
    await page.type('[aria-label="New client\'s name"]', 'A new made-up client');
    await act(() => {
      page
        .find('[data-client-add]')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await settle();
    expect(opened).toHaveLength(2);
    expect(opened[1]).toBe(`/clients/?client=${clients[0]?.clientId}&view=card`);
  });
}

function case5(): void {
  it('notifies creation without opening a client after its form has unmounted', async () => {
    let answer: ((value: Response) => void) | undefined;
    const opened: string[] = [];
    const client = new OperationsClient({
      origin: 'http://api.test',
      businessKey: 'alpha',
      signedIn: true,
      fetch: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    const page = await mount(
      <AddClient
        client={client}
        onAdded={() => {
          opened.push('reload');
        }}
        onCreated={(id) => {
          opened.push(id);
        }}
      />,
    );
    await page.type('input', 'Delayed client');
    await act(() => {
      page.find('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await page.render(<p>Another business</p>);
    await act(() => {
      answer?.(json({ ok: true, detail: { clientId: clients[0]?.clientId } }));
    });
    await settle();
    expect(opened).toEqual(['reload']);
  });
}

function case6(): void {
  it.each([false, true])(
    'refreshes a closed form’s board only while its scope remains mounted (left=%s)',
    async (left) => {
      let answer: ((value: Response) => void) | undefined;
      const { page, calls, opened } = await board(
        () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
          }),
      );
      await page.click('.clientboard__tabs button');
      await page.type('[aria-label="New client\'s name"]', 'Delayed closed form client');
      await act(() => {
        page
          .find('[data-client-add]')
          ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      await page.click('.clientboard__tabs button');
      expect(page.find('[data-client-add]')).toBeNull();
      if (left) await page.render(<p>Another business</p>);
      await act(() => {
        answer?.(json({ ok: true, detail: { clientId: clients[0]?.clientId } }));
      });
      await settle();
      expect(calls.filter((path) => path.endsWith('/client/board'))).toHaveLength(left ? 1 : 2);
      expect(opened).toEqual([]);
    },
  );
}

function case7(): void {
  it('opens a direct card link on the page with its explicit view', async () => {
    const id = clients[0]?.clientId;
    const { view } = await open(`/clients/?client=${id}&view=card`);
    expect(
      view.host.querySelector<HTMLElement>('.content [data-client-record]')?.dataset[
        'clientRecord'
      ],
    ).toBe(id);
  });
}
