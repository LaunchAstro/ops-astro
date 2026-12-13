// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { Leads, type LeadRow } from '../../apps/web/src/screens/clients/Leads.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, settle } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';

const NOW = Date.parse('2026-12-10T10:00:00Z');
const row = (name: string, days: number, lifecycle: string | null = 'Lead'): LeadRow => ({
  clientId: name,
  name,
  industry: 'Dental',
  mainContact: 'Ada',
  lifecycle,
  createdAt: new Date(NOW - days * 86_400_000).toISOString(),
});
const ROWS = [
  row('Fresh Clinic', 2, '  l E aD '),
  row('Older Clinic', 14),
  row('Stale Clinic', 21),
  row('Active Clinic', 22, 'Active'),
  row('Unset Clinic', 1, null),
];
afterEach(() => vi.restoreAllMocks());

async function screen(rows = ROWS) {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  const onOpen = vi.fn();
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: () => Promise.resolve(json({})),
  });
  const page = await mount(
    <Leads rows={rows} client={client} grantKey="alpha:ada" onOpen={onOpen} onCreated={onOpen} />,
  );
  return { page, onOpen };
}

it('Leads includes only Lead regardless of case and spaces, with contact, industry, stage and age', async () => {
  const { page } = await screen();
  expect(page.all('th').map((el) => el.textContent)).toEqual([
    'Lead',
    'Contact',
    'Industry',
    'Stage',
    'Age',
  ]);
  expect(page.all('tbody tr').length).toBe(3);
  expect(page.text()).toContain('Fresh Clinic');
  expect(page.text()).not.toContain('Active Clinic');
  expect(page.text()).not.toContain('Unset Clinic');
  expect(page.text()).toContain('Ada');
  expect(page.text()).toContain('Dental');
  expect(page.text()).toContain('21d');
});

it('only ages of 21 days or more use the warning style', async () => {
  const { page } = await screen([
    row('Twenty Clinic', 20),
    row('Old Clinic', 21),
    row('Oldest Clinic', 33),
  ]);
  expect(page.all('.leads__age.is-stale').map((el) => el.textContent)).toEqual(['21d', '33d']);
});

it('age facets narrow leads, Lead stays fixed, and Clear all resets the optional filters', async () => {
  const { page } = await screen();
  await page.click('[data-lead-facet="week"]');
  expect(page.all('tbody tr').length).toBe(1);
  await page.click('[data-lead-clear]');
  await page.click('[data-lead-facet="sitting"]');
  expect(page.all('tbody tr').length).toBe(2);
  expect(page.find('[data-lead-facet="stage"]')?.hasAttribute('disabled')).toBe(true);
  expect(page.find('[data-lead-facet="stage"]')?.getAttribute('title')).toBe(
    'All rows here have lifecycle Lead',
  );
  expect(page.find('[data-lead-facet="stage"]')?.getAttribute('aria-pressed')).toBe('true');
  await page.click('[data-lead-clear]');
  expect(page.all('tbody tr').length).toBe(3);
  await page.type('[aria-label="Search leads"]', 'Fresh');
  expect(page.all('tbody tr').length).toBe(1);
  await page.type('[aria-label="Search leads"]', 'Nothing matches');
  expect(page.text()).toContain('No lead matches that. Drop a filter to widen the book.');
});

it('a lead row opens its card and leaves the table when refreshed with lifecycle Active', async () => {
  const { page, onOpen } = await screen();
  await page.click('tbody tr button');
  expect(onOpen).toHaveBeenCalledWith('Fresh Clinic');
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: () => Promise.resolve(json({})),
  });
  await page.render(
    <Leads
      rows={[row('Fresh Clinic', 2, 'Active')]}
      client={client}
      grantKey="alpha:ada"
      onOpen={onOpen}
      onCreated={onOpen}
    />,
  );
  expect(page.text()).not.toContain('Fresh Clinic');
  await settle();
});
