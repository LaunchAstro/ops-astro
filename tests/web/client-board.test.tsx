// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* oxlint-disable no-await-in-loop -- each filter changes the same mounted board in sequence. */
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AddClient } from '../../apps/web/src/screens/clients/add-client.tsx';
import { SCREENS } from '../../apps/web/src/screen-registry.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import type { ClientBoardRow } from '../../packages/core-wire/src/views-client-board.ts';
import { mount, settle } from '../surfaces/mount.tsx';
import { press } from './frame-support.tsx';
import { json, open } from './mp-2-1-support.tsx';
import { hostedStandIn } from '../support/hosted-stand-in.ts';
import { held } from './work-log-stand-in.tsx';

const rows: readonly Omit<ClientBoardRow, 'source' | 'campaign'>[] = [
  {
    clientId: '10000000-0000-4000-8000-000000000001',
    name: 'Example Dental',
    industry: 'Dental',
    lifecycle: 'Active',
    type: 'Business',
    mainContact: 'Example Person',
    tags: ['Priority', 'Regional'],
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
const clients = rows.map((row) => Object.assign(row, { source: null, campaign: null }));

const createdClient = { ok: true, detail: { clientId: '10000000-0000-4000-8000-000000000004' } };
const toggle = '.clientboard__tabs button';
const nameField = '[data-client-add] input';
const submit = '[data-client-add] button[type="submit"]';

async function board() {
  const calls: string[] = [];
  const opened: string[] = [];
  const create = held();
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: hostedStandIn((input) => {
      const path = new URL(String(input)).pathname;
      calls.push(path);
      if (path.endsWith('/client/create')) return create.response;
      return Promise.resolve(json({ ok: true, clients }));
    }).fetch,
  });
  const screen = (address = '/clients/') =>
    SCREENS['agency:clients']({
      client,
      address,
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
    });
  const page = await mount(screen());
  await act(vi.dynamicImportSettled);
  await settle();
  const finish = () => act(() => create.release(createdClient));
  return { page, calls, opened, finish, screen };
}

const names = (page: Awaited<ReturnType<typeof board>>['page']) =>
  page.all('.clientboard__name').map((node) => node.textContent);

describe('the Clients board', () => {
  it('draws six columns from one list read and excludes leads regardless of case and whitespace', async () => {
    const { page, calls } = await board();
    expect(page.all('thead th').map((cell) => cell.textContent?.trim())).toEqual([
      'Client',
      'Contact',
      'Engagement',
      'Tags',
      'Monthly $',
      'Open work',
    ]);
    expect(names(page)).toEqual(['Example Dental', 'Example Charity']);
    expect(page.text()).toContain('Example Person');
    expect(page.text()).toContain('$2,700');
    const values = (selector: string) => page.all(selector).map((cell) => cell.textContent);
    expect(values('td[data-key="engagement"]')).toEqual(['Business', 'Nonprofit']);
    expect(values('tbody tr:first-child .chip')).toEqual(['Priority', 'Regional']);
    expect(values('tbody tr:last-child .chip')).toEqual(['Local']);
    expect(page.find('tbody')?.textContent).not.toMatch(/SEO|Design/u);
    expect(calls).toEqual(['/api/b/alpha/client/board']);
  });

  searchSuggestions();
  tableActions();
  formChangesDuringCreation();
  cardNavigation();
});

function searchSuggestions(): void {
  it('search suggests clients, tags, services, engagements and industries, then explains and clears a reading', async () => {
    const { page } = await board();
    const field = page.host.querySelector<HTMLInputElement>('[data-board-search]')!;
    field.focus();
    await page.type('[data-board-search]', 'De');
    await press(field, 'Escape');
    expect(field.value).toBe('De');
    expect(page.find('[role="listbox"]')).toBeNull();
    await page.type('[data-board-search]', 'Dent');
    expect(page.find('[role="option"]')?.textContent).toContain('Example Dental');
    await press(field, 'Enter');
    expect(names(page)).toEqual(['Example Dental']);
    expect(page.text()).toContain('Reading this as');
    await page.click('.cbd__clear');
    expect(names(page)).toHaveLength(2);
  });

  it('replaces old suggestions and applies the new tag only on click, keeping focus', async () => {
    const { page } = await board();
    const field = page.host.querySelector<HTMLInputElement>('[data-board-search]')!;
    field.focus();
    await page.type('[data-board-search]', 'Dent');
    await page.type('[data-board-search]', 'Loc');
    expect(page.all('[role="option"]')).toHaveLength(1);
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    await act(() => {
      page.find('[role="option"]')?.dispatchEvent(down);
    });
    expect(down.defaultPrevented).toBe(true);
    expect(names(page)).toHaveLength(2);
    await page.click('[role="option"]');
    expect(document.activeElement).toBe(field);
    expect(names(page)).toEqual(['Example Charity']);
  });
}

function tableActions(): void {
  it('each facet narrows the table and a search with no match gives the honest sentence', async () => {
    const { page } = await board();
    for (const [kind, value] of [
      ['Tag', 'Priority'],
      ['Service', 'SEO'],
      ['Engagement', 'Business'],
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
    await press(page.find('[data-board-search]')!, 'Enter');
    expect(page.text()).toContain('No client matches that.');
    expect(page.text()).toContain('Drop a filter to widen the book.');
  });

  it.each(['A new made-up client', '  "Metro"  '])('two clicks open %s once', async (name) => {
    const { page, opened, calls, finish } = await board();
    await page.click('tbody tr');
    expect(opened).toEqual([`/clients/?client=${clients[0]?.clientId}&view=card`]);
    const newClient = page.host.querySelector<HTMLButtonElement>(toggle)!;
    expect(newClient.type).toBe('button');
    expect(newClient.textContent).toBe('New client');
    await page.click(toggle);
    expect(newClient.getAttribute('aria-expanded')).toBe('true');
    await page.type('[aria-label="New client\'s name"]', name);
    const button = page.host.querySelector<HTMLButtonElement>(submit)!;
    expect(button.textContent).toBe('Create client');
    await act(() => {
      button.click();
      button.click();
    });
    expect(calls.filter((path) => path.endsWith('/client/create'))).toHaveLength(1);
    expect(button.disabled).toBe(true);
    await finish();
    expect(newClient.getAttribute('aria-expanded')).toBe('false');
    expect(page.find('[data-client-add]')).toBeNull();
    expect(opened).toHaveLength(2);
    expect(opened[1]).toBe(`/clients/?client=${createdClient.detail.clientId}&view=card`);
    expect(calls.filter((path) => path.endsWith('/client/board'))).toHaveLength(2);
  });
}

function formChangesDuringCreation(): void {
  it('notifies creation without opening a client after its form has unmounted', async () => {
    const create = held();
    const onAdded = vi.fn();
    const onCreated = vi.fn();
    const client = new OperationsClient({
      origin: 'http://api.test',
      businessKey: 'alpha',
      signedIn: true,
      fetch: () => create.response,
    });
    const page = await mount(<AddClient client={client} onAdded={onAdded} onCreated={onCreated} />);
    await page.type('input', 'Delayed client');
    await page.click(submit);
    await page.render(<p>Another business</p>);
    await act(() => create.release(createdClient));
    expect(onAdded).toHaveBeenCalledOnce();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it.each([
    { sent: 'First client', edits: ['Second client'] },
    { sent: 'Metro', edits: ['Metro '] },
    { sent: 'Metro', edits: ['', 'Metro'] },
  ])('keeps $edits typed after sending "$sent" and refreshes once', async ({ sent, edits }) => {
    const { page, calls, opened, finish } = await board();
    await page.click(toggle);
    await page.type(nameField, sent);
    await page.click(submit);
    const field = page.host.querySelector<HTMLInputElement>(nameField)!;
    field.focus();
    for (const edit of edits) await page.type(nameField, edit);
    await finish();
    expect(page.host.querySelector<HTMLInputElement>(nameField)?.value).toBe(edits.at(-1));
    expect(document.activeElement).toBe(field);
    expect(opened).toEqual([]);
    expect(calls.filter((path) => path.endsWith('/client/board'))).toHaveLength(2);
  });
}

function cardNavigation(): void {
  it('refreshes without opening a card after the person switches to Leads', async () => {
    const { page, calls, opened, finish, screen } = await board();
    await page.click(toggle);
    await page.type(nameField, 'First client');
    await page.click(submit);
    await page.render(screen('/clients/leads/'));
    expect(page.find('[data-client-board]')?.closest('[hidden]')).not.toBeNull();
    const before = calls.length;
    await finish();
    expect(opened).toEqual([]);
    expect(calls.slice(before)).toEqual(['/api/b/alpha/client/board']);
  });

  it.each([false, true])(
    'refreshes a closed form’s board only while its scope remains mounted (left=%s)',
    async (left) => {
      const { page, calls, opened, finish } = await board();
      await page.click(toggle);
      await page.type(nameField, 'Delayed closed form client');
      await page.click(submit);
      await page.click(toggle);
      expect(page.find('[data-client-add]')).toBeNull();
      if (left) await page.render(<p>Another business</p>);
      await finish();
      expect(calls.filter((path) => path.endsWith('/client/board'))).toHaveLength(left ? 1 : 2);
      expect(opened).toEqual([]);
    },
  );

  it('opens a direct card link on the page with its explicit view', async () => {
    const id = clients[0]?.clientId;
    const { view } = await open(`/clients/?client=${id}&view=card`);
    await act(vi.dynamicImportSettled);
    expect(
      view.host.querySelector<HTMLElement>('.content [data-client-record]')?.dataset[
        'clientRecord'
      ],
    ).toBe(id);
  });
}
