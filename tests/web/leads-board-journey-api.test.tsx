// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite invariant: The mounted Leads and Clients routes create and convert the same client through the real API and card editor, preserving every other fact; the agency rollup refreshes both lists while the converted card stays open beside the page.
// New lead and conversion through the mounted route and existing card editor, using the real
// API and database. No post-conversion rows are supplied by the test.
import { randomUUID } from 'node:crypto';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { pageAt } from '../../apps/web/src/manifest.ts';
import { pathTo } from '../../apps/web/src/routes.ts';
import { serverUrl } from '../acceptance/world.ts';
import { useClientsWorld } from '../authority/c32-clients-world.ts';
import { fieldOf, recordOf, type RecordOnWire } from '../records/client-record-world.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { press, until } from './brand-voice-screen-world.tsx';
import { leadBoardApi, LeadBoardWalk, LeadBoardDockWalk } from './leads-board-world.tsx';

useClientsWorld();

describe.skipIf(serverUrl === undefined)('a Lead becomes a client on the mounted board', () => {
  it(
    'creates and opens a Lead once, edits its lifecycle, and finds the same record in Clients with every other fact kept',
    creationJourney,
  );
  it(
    'refreshes both lists on the rollup floor after conversion in a card that stays open beside the page',
    dockConversionJourney,
  );
});

async function creationJourney(): Promise<void> {
  const api = leadBoardApi();
  const page = await mount(<LeadBoardWalk client={api.client} />);
  await act(vi.dynamicImportSettled);
  expect(pageAt(pathTo('agency:leads'))?.page.label, 'the product has its Leads page').toBe(
    'Leads',
  );
  await until('Leads is read', () => page.find('.leads') !== null);
  const name = `Journey Clinic ${randomUUID().slice(0, 6)}`;
  await press(page, '.leads', 'New lead');
  await page.type(`[aria-label="New lead's name"]`, name);
  await page.click('.leads__new button[type="submit"]');
  await until('the created lead card opens', () => page.find('[data-client-record]') !== null);
  const id = openedId(page);
  expect(id).toBeTruthy();
  if (id === null || id === undefined) throw new Error('No opened client id');
  const creates = api.calls.filter((call) => call.path.endsWith('/client/create'));
  expect(creates).toHaveLength(1);
  expect(creates[0]?.body).toMatchObject({ name, lifecycle: 'Lead' });
  expect(fieldOf(await recordOf(id), 'lifecycle')?.value).toBe('Lead');
  await leadIsSeparate(page, name, id);
  const before = await saveDetails(page, id);
  await changeLifecycle(page);
  await page.click('[data-client-record] [aria-label="All clients"]');
  await until('the converted client is read', () => page.text().includes(name));
  expect(page.all('.clientboard__name').map((node) => node.textContent)).toContain(name);
  await page.click('#clients-tab-leads');
  await until('Leads is reread after conversion', () => page.find('.leads') !== null);
  expect(page.all('.leads__name').map((node) => node.textContent)).not.toContain(name);
  await page.click('#clients-tab-clients');
  await until('Clients is read again', () =>
    page.all('.clientboard__name').some((node) => node.textContent === name),
  );
  await page.click(`.clientboard [data-row="${id}"]`);
  await until('the same card opens from Clients', () => page.find('[data-client-record]') !== null);
  expect(openedId(page)).toBe(id);
  const after = await recordOf(id);
  expect(after.name).toBe(before.name);
  expect(fieldOf(after, 'lifecycle')?.value).toBe('Active');
  expect(otherFacts(after)).toEqual(otherFacts(before));
}

async function dockConversionJourney(): Promise<void> {
  const api = leadBoardApi();
  const name = `Dock Clinic ${randomUUID().slice(0, 6)}`;
  const made = await api.client.mutate('client.create', { name, lifecycle: 'Lead' });
  expect(made).toHaveProperty('ok', true);
  if (!('ok' in made)) throw new Error('No lead created');
  const id = made.value.recordId;
  let page: Mounted | undefined;
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    page = await mount(<LeadBoardDockWalk client={api.client} />);
    const view = page;
    await until('the Lead is read on the page', () =>
      view.all('.leads__name').some((node) => node.textContent === name),
    );
    expect(page.find(`.clientboard [data-row="${id}"]`)).toBeNull();
    await page.click(`[data-lead-board-walk] [aria-label="Open ${name}'s record"]`);
    await until(
      'the card is read beside the page',
      () => view.find('[data-client-facts]') !== null,
    );
    await changeLifecycle(page);
    const reads = api.calls.filter((call) => call.path.endsWith('/client/board')).length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    await until(
      'the converted Lead leaves the still-mounted page',
      () => !view.all('.leads__name').some((node) => node.textContent === name),
    );
    expect(api.calls.filter((call) => call.path.endsWith('/client/board')).length).toBeGreaterThan(
      reads,
    );
    await page.click('#clients-tab-clients');
    await until(
      'the same record arrives in Clients',
      () => view.find(`.clientboard [data-row="${id}"]`) !== null,
    );
    expect(openedId(page)).toBe(id);
    expect(fieldOf(await recordOf(id), 'lifecycle')?.value).toBe('Active');
  } finally {
    await page?.unmount();
    vi.useRealTimers();
  }
}

const otherFacts = (record: RecordOnWire) =>
  record.fields
    .filter((field) => field.key !== 'lifecycle')
    .map((field) => [field.key, field.value]);

async function openFactsEditor(page: Mounted): Promise<void> {
  await page.click('[data-client-record] [title="Edit facts"]');
  if (page.find('.clcard__more > button[aria-expanded="false"]') !== null) {
    await page.click('.clcard__more > button');
  }
}

async function saveDetails(page: Mounted, id: string): Promise<RecordOnWire> {
  await until('the lead card is read', () => page.find('[data-client-facts]') !== null);
  await openFactsEditor(page);
  await page.type('#client-field-industry', 'Dental');
  await page.type('#client-field-source', 'Website enquiry');
  await page.click('[data-client-edit] button[type="submit"]');
  await until('details are saved', () => page.find('[data-client-edit]') === null);
  const record = await recordOf(id);
  expect(fieldOf(record, 'industry')?.value).toBe('Dental');
  expect(fieldOf(record, 'source')?.value).toBe('Website enquiry');
  return record;
}

async function changeLifecycle(page: Mounted): Promise<void> {
  await openFactsEditor(page);
  await page.type('#client-field-lifecycle', 'Active');
  await page.click('[data-client-edit] button[type="submit"]');
  await until(
    'lifecycle is saved on the card',
    () =>
      page.find('[data-client-edit]') === null &&
      page.find('[data-client-facts] [data-field="lifecycle"]')?.textContent?.includes('Active') ===
        true,
  );
}

async function leadIsSeparate(page: Mounted, name: string, id: string): Promise<void> {
  await page.click('[data-client-record] [aria-label="All clients"]');
  await until(
    'Clients is read before conversion',
    () => page.find('.clientboard [data-outcome="ready"]') !== null,
  );
  expect(page.all('.clientboard__name').map((node) => node.textContent)).not.toContain(name);
  await page.click('#clients-tab-leads');
  await until('the new Lead appears in Leads', () =>
    page.all('.leads__name').some((node) => node.textContent === name),
  );
  await page.click(`[aria-label="Open ${name}'s record"]`);
  await until(
    'the same Lead card opens from its row',
    () => page.find('[data-client-record]') !== null,
  );
  expect(openedId(page)).toBe(id);
}

const openedId = (page: Mounted): string | undefined =>
  page.host.querySelector<HTMLElement>('[data-client-record]')?.dataset['clientRecord'];
