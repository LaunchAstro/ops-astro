// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { ClientsRoute } from '../../apps/web/src/screens/clients/ClientsRoute.tsx';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { CLIENT_BOARD } from '../visual/made-up-client-board.ts';
import { CLIENT_READS } from '../visual/made-up-client-record.ts';
import { HARBOUR, MERIDIAN } from '../visual/made-up-access.ts';
import { press } from './frame-support.tsx';
import { json, open, silent } from './mp-2-1-support.tsx';

const PANEL = '[data-panel-id="clients"] [data-client-record]';

async function openBoard(fetch: typeof globalThis.fetch) {
  const { view } = await open('/clients/', { fetch });
  await act(vi.dynamicImportSettled);
  await settle();
  return view;
}

async function openFromBoard(fetch: typeof globalThis.fetch) {
  const view = await openBoard(fetch);
  await view.click('tbody tr:first-child td[data-key="tags"]');
  await act(vi.dynamicImportSettled);
  await settle();
  expect(view.host.querySelector<HTMLElement>(PANEL)?.dataset['clientRecord']).toBe(
    HARBOUR.clientId,
  );
  return view;
}

function checkFacts(view: Mounted, engagement: string, tags: string[]) {
  const row = 'tbody tr:first-child';
  expect(view.find(`${row} td[data-key="engagement"]`)?.textContent).toBe(engagement);
  expect(view.all(`${row} td[data-key="tags"] .chip`).map((tag) => tag.textContent)).toEqual(tags);
  expect(view.find(`${PANEL} [data-field="client_type"] .clcard__fk`)?.textContent).toBe(
    'Engagement',
  );
  expect(view.find(`${PANEL} [data-field="client_type"] .clcard__fv`)?.textContent).toBe(
    engagement,
  );
  expect(view.find(`${PANEL} [data-client-tags] .clcard__fk`)?.textContent).toBe('Tags');
  expect(view.all(`${PANEL} [data-client-tags] .chip`).map((tag) => tag.textContent)).toEqual(tags);
  expect(view.host.querySelector(PANEL)?.textContent).not.toMatch(/SEO|Grow|Websites|Priority/u);
  expect(
    view.find('[data-client-services], [data-field="package"], [data-field="services"]'),
  ).toBeNull();
}

it('opens the list row in the current card with its own engagement and tags, never services or package', async () => {
  const calls: string[] = [];
  const view = await openFromBoard((url) => {
    const path = String(url);
    calls.push(path);
    if (path.endsWith('/client/board')) return Promise.resolve(json(CLIENT_BOARD));
    if (path.endsWith('/record/get')) return Promise.resolve(json(CLIENT_READS['record.get']));
    return silent(url);
  });
  checkFacts(view, 'Retainer', ['Allied health']);
  expect(calls.some((path) => path.endsWith('/service/list'))).toBe(false);
});

it('shows empty facts on both surfaces even when the client has services and a package', async () => {
  const original = CLIENT_READS['record.get'];
  const fields = original.record.fields.map((field) =>
    field.key === 'client_type' ? { ...field, value: null } : field,
  );
  const clients = CLIENT_BOARD.clients.map((client) =>
    client.clientId === HARBOUR.clientId ? { ...client, tags: [], type: null } : client,
  );
  const view = await openFromBoard((url) => {
    const path = String(url);
    if (path.endsWith('/client/board')) return Promise.resolve(json({ ok: true, clients }));
    if (path.endsWith('/record/get'))
      return Promise.resolve(
        json({ ...original, tags: [], record: { ...original.record, fields } }),
      );
    return silent(url);
  });
  checkFacts(view, 'not set', []);
  expect(view.find('tbody tr:first-child td[data-key="tags"]')?.textContent).toBe('none tagged');
  expect(view.find(`${PANEL} [data-client-tags] .clcard__fv`)?.textContent).toBe('none tagged');
  expect(view.find('tbody tr:nth-child(2) td[data-key="tags"]')?.textContent).toBe('Priority');
});

const answer = (body: unknown) => Promise.resolve(json(body));
const extra = { recordId: 't-local', name: 'Local', revision: 1 };

const link = { recordId: HARBOUR.clientId, tagRecordId: extra.recordId };
function editableBook(engagement = 'Retainer', canManage = false) {
  const original = CLIENT_READS['record.get'];
  const writes: unknown[] = [];
  let added: typeof extra | null = null;
  let saved = false;
  const fetch: typeof globalThis.fetch = (url, init) => {
    const path = String(url);
    const tags = added === null ? original.tags : [...original.tags, added];
    const type = saved ? 'Ad hoc' : engagement;
    if (path.endsWith('/client/board')) {
      const names = tags.map((tag) => tag.name);
      const clients = CLIENT_BOARD.clients.map((client) =>
        client.clientId === HARBOUR.clientId ? { ...client, tags: names, type } : client,
      );
      return answer({ ok: true, clients });
    }
    if (path.endsWith('/record/get')) {
      const fields = original.record.fields.map((field) =>
        field.key === 'client_type' ? { ...field, value: type } : field,
      );
      return answer({
        ...original,
        tags,
        record: { ...original.record, fields, revision: saved ? 4 : 3 },
      });
    }
    if (path.endsWith('/client_tag/list')) return answer({ ok: true, tags: [extra], canManage });
    if (path.endsWith('/service/list') || /\/record\/(link|unlink|create|update)$/u.test(path)) {
      const { operationId: _id, ...body } = JSON.parse(String(init?.body)) as Record<
        string,
        unknown
      >;
      writes.push([path.split('/').slice(-2).join('.'), body]);
      if (path.endsWith('/record/link')) added = extra;
      if (path.endsWith('/record/create')) added = { ...extra, recordId: 't-new', name: 'Loc' };
      if (path.endsWith('/record/update')) saved = true;
      return answer({ ok: true, recordId: HARBOUR.clientId, revision: saved ? 4 : 3 });
    }
    return silent(url);
  };
  return { fetch, writes };
}

it('the panel changes only engagement and client tags, and the refreshed list and panel agree', async () => {
  const { fetch, writes } = editableBook();
  const view = await openFromBoard(fetch);
  await view.click(`[aria-label="Edit ${HARBOUR.name}'s facts"]`);
  await view.type('#client-tag-input', 'Loc');
  await view.click('[data-client-tag-row="t-local"]');
  await settle();
  await view.choose('select[aria-label="Engagement"]', 'Ad hoc');
  await view.click('[data-client-edit] button[type="submit"]');
  await settle();
  await view.unmount();
  checkFacts(await openFromBoard(fetch), 'Ad hoc', ['Allied health', 'Local']);
  expect(writes).toEqual([
    ['record.link', link],
    [
      'record.update',
      { recordId: HARBOUR.clientId, expectedRevision: 3, fields: { client_type: 'Ad hoc' } },
    ],
  ]);
});

const create = { type: 'client_tag', clientRecordId: HARBOUR.clientId, fields: { name: 'Loc' } };
it.each([
  ['Local', 'record.link', link],
  ['Loc', 'record.create', create],
] as const)(
  'chooses %s by keyboard without replacing a legacy engagement or writing services',
  async (label, command, body) => {
    const { fetch, writes } = editableBook('Project', true);
    const view = await openBoard(fetch);
    await press(view.find('tbody tr:first-child')!, 'Enter');
    await act(vi.dynamicImportSettled);
    await settle();
    checkFacts(view, 'Project', ['Allied health']);
    await view.click(`[aria-label="Edit ${HARBOUR.name}'s facts"]`);
    const input = view.find('#client-tag-input')!;
    await view.type('#client-tag-input', 'Lo');
    await press(input, 'Escape');
    expect(view.find('#client-tag-menu')).toBeNull();
    expect(writes).toEqual([]);
    await view.type('#client-tag-input', 'Loc');
    await press(input, 'ArrowDown');
    if (command === 'record.link') await press(input, 'ArrowUp');
    expect((await press(input, 'Enter')).defaultPrevented).toBe(true);
    await settle();
    expect(writes).toEqual([[command, body]]);
    await view.unmount();
    checkFacts(await openFromBoard(fetch), 'Project', ['Allied health', label]);
  },
);

function boardRead(book = CLIENT_BOARD) {
  const calls: string[] = [];
  const fetch: typeof globalThis.fetch = (url) => {
    const path = String(url);
    if (!path.endsWith('/client/board')) return silent(url);
    calls.push(path);
    return answer(book);
  };
  return { fetch, calls };
}

it.each([
  ['service', HARBOUR.name, 'none tagged'],
  ['tag', MERIDIAN.name, 'Hosting'],
])('filters by %s when a tag and a service share a name', async (kind, name, tags) => {
  const clients = CLIENT_BOARD.clients.map((row) =>
    row.clientId === HARBOUR.clientId
      ? { ...row, services: ['Hosting', 'SEO'], tags: [], type: null }
      : { ...row, services: [], tags: ['Hosting'] },
  );
  const { fetch, calls } = boardRead({ ok: true, clients });
  const view = await openBoard(fetch);
  await view.click('[data-funnel]');
  if (view.find('[data-showall]')?.getAttribute('aria-expanded') === 'false')
    await view.click('[data-showall]');
  await view.click(`[data-add="client-board:${kind}:Hosting"]`);
  expect(view.all('.clientboard__name').map((cell) => cell.textContent)).toEqual([name]);
  expect(view.find('td[data-key="tags"]')?.textContent).toBe(tags);
  expect(calls).toEqual(['/api/b/alpha/client/board']);
});

it('shows an empty book without a placeholder client or tag', async () => {
  const view = await openBoard(boardRead({ ok: true, clients: [] }).fetch);
  expect(view.text()).toContain('Your book has no clients yet.');
  expect(view.all('tbody tr')).toHaveLength(0);
});

it('keeps engagement and tags in the table on a narrow screen', async () => {
  vi.stubGlobal('innerWidth', 390);
  try {
    const { fetch, calls } = boardRead();
    const view = await openBoard(fetch);
    expect(view.all('th').map((cell) => cell.textContent)).toEqual([
      'Client',
      'Contact',
      'Engagement',
      'Tags',
      'Open work',
    ]);
    expect(view.find('td[data-key="engagement"]')?.textContent).toBe('Retainer');
    expect(view.all('td[data-key="tags"] .chip')).toHaveLength(2);
    // At 11px with 0.06em tracking, the 13 mono characters need 94.38px.
    // Add 13.2px for the chip and 24px for the cell to keep the tag on one line.
    expect(view.find('td[data-key="tags"] .chip')?.textContent).toBe('Allied health');
    const grip = view.find('[aria-label="Resize Tags"]');
    expect(Number(grip?.getAttribute('aria-valuemin'))).toBeGreaterThanOrEqual(132);
    expect(calls).toEqual(['/api/b/alpha/client/board']);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(['Engagement', 'Tags'])(
  'sorts by %s in both directions without rereading',
  async (column) => {
    const { fetch, calls } = boardRead();
    const view = await openBoard(fetch);
    const names = () => view.all('.clientboard__name').map((node) => node.textContent);
    const sort = `[title="Sort by ${column}"]`;
    await view.click(sort);
    const ascending =
      column === 'Engagement' ? [MERIDIAN.name, HARBOUR.name] : [HARBOUR.name, MERIDIAN.name];
    expect(names()).toEqual(ascending);
    await view.click(sort);
    expect(names()).toEqual(ascending.toReversed());
    await view.click(sort);
    expect(names()).toEqual([HARBOUR.name, MERIDIAN.name]);
    expect(calls).toEqual(['/api/b/alpha/client/board']);
  },
);

it.each([
  ['person', 'alpha', 'bo'],
  ['business', 'bravo', 'ada'],
])(
  'a different %s sees only their own client facts and filter choices',
  async (_, business, person) => {
    const screen = (businessKey: string, reader: string, clientId: string) => {
      const clients = CLIENT_BOARD.clients.filter((row) => row.clientId === clientId);
      const client = new OperationsClient({
        origin: '',
        businessKey,
        signedIn: true,
        fetch: boardRead({ ok: true, clients }).fetch,
      });
      return (
        <ClientsRoute client={client} grantKey={`${businessKey}:${reader}`} navigate={vi.fn()} />
      );
    };
    const view = await mount(screen('alpha', 'ada', HARBOUR.clientId));
    await settle();
    expect(view.find('tbody')?.textContent).toContain('Allied health');
    await view.render(screen(business, person, MERIDIAN.clientId));
    await settle();
    expect(view.find('tbody')?.textContent).toContain('Priority');
    await view.click('[data-funnel]');
    if (view.find('[data-showall]')?.getAttribute('aria-expanded') === 'false')
      await view.click('[data-showall]');
    expect(view.find('[data-add="client-board:engagement:Business"]')).not.toBeNull();
    expect(view.find('[data-add="client-board:tag:Priority"]')).not.toBeNull();
    expect(view.text()).not.toMatch(/Harbour Physio|Retainer|Allied health|SEO/u);
  },
);
